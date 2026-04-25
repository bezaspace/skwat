"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";
import { id } from "@instantdb/react";
import { Button } from "@/components/ui/button";
import { db, isInstantConfigured } from "@/lib/db";

type RepPhase = "waiting" | "down" | "up";
type SaveState = "idle" | "saving" | "saved" | "error";

const POSE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task";
const VISION_WASM_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm";

const LANDMARK = {
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftHip: 23,
  rightHip: 24,
};

type Landmark = {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
};

function landmarkVisible(point?: Landmark) {
  return Boolean(point && (point.visibility ?? 1) > 0.35);
}

function getShoulderPressPhase(points: Landmark[]): RepPhase | null {
  const leftShoulder = points[LANDMARK.leftShoulder];
  const rightShoulder = points[LANDMARK.rightShoulder];
  const leftWrist = points[LANDMARK.leftWrist];
  const rightWrist = points[LANDMARK.rightWrist];
  const leftHip = points[LANDMARK.leftHip];
  const rightHip = points[LANDMARK.rightHip];

  if (!landmarkVisible(leftShoulder) || !landmarkVisible(rightShoulder)) {
    return null;
  }

  const visibleWrists = [leftWrist, rightWrist].filter(landmarkVisible);
  if (visibleWrists.length === 0) {
    return null;
  }

  const shoulderY = (leftShoulder.y + rightShoulder.y) / 2;
  const wristY =
    visibleWrists.reduce((total, point) => total + point.y, 0) /
    visibleWrists.length;
  const hipPoints = [leftHip, rightHip].filter(landmarkVisible);
  const hipY =
    hipPoints.length > 0
      ? hipPoints.reduce((total, point) => total + point.y, 0) /
        hipPoints.length
      : shoulderY + 0.32;
  const torsoHeight = Math.max(0.22, Math.abs(hipY - shoulderY));
  const wristLift = shoulderY - wristY;

  const overheadThreshold = Math.max(0.08, torsoHeight * 0.26);
  const rackThreshold = Math.max(-0.02, torsoHeight * 0.05);

  if (wristLift > overheadThreshold) {
    return "up";
  }

  if (wristLift < rackThreshold) {
    return "down";
  }

  return "waiting";
}

function drawPose(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  points?: Landmark[],
) {
  const context = canvas.getContext("2d");
  if (!context || video.videoWidth === 0 || video.videoHeight === 0) {
    return;
  }

  const width = video.videoWidth;
  const height = video.videoHeight;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  context.clearRect(0, 0, width, height);

  if (!points?.length) {
    return;
  }

  const connections = [
    [11, 12],
    [11, 13],
    [13, 15],
    [12, 14],
    [14, 16],
    [11, 23],
    [12, 24],
    [23, 24],
  ];

  context.lineWidth = 5;
  context.lineCap = "round";
  context.strokeStyle = "rgba(83, 232, 207, 0.88)";
  for (const [from, to] of connections) {
    const start = points[from];
    const end = points[to];
    if (!landmarkVisible(start) || !landmarkVisible(end)) {
      continue;
    }
    context.beginPath();
    context.moveTo(start.x * width, start.y * height);
    context.lineTo(end.x * width, end.y * height);
    context.stroke();
  }

  for (const index of [
    LANDMARK.leftShoulder,
    LANDMARK.rightShoulder,
    LANDMARK.leftElbow,
    LANDMARK.rightElbow,
    LANDMARK.leftWrist,
    LANDMARK.rightWrist,
  ]) {
    const point = points[index];
    if (!landmarkVisible(point)) {
      continue;
    }
    context.beginPath();
    context.fillStyle =
      index === LANDMARK.leftWrist || index === LANDMARK.rightWrist
        ? "rgba(255, 173, 92, 0.95)"
        : "rgba(238, 244, 255, 0.95)";
    context.arc(point.x * width, point.y * height, 7, 0, Math.PI * 2);
    context.fill();
  }
}

export default function Home() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastVideoTimeRef = useRef(-1);
  const phaseRef = useRef<RepPhase>("waiting");
  const isSetActiveRef = useRef(false);
  const startTimeRef = useRef<Date | null>(null);
  const upFramesRef = useRef(0);
  const downFramesRef = useRef(0);
  const readyForPressRef = useRef(false);
  const countRef = useRef(0);

  const [isBooting, setIsBooting] = useState(false);
  const [isCameraReady, setIsCameraReady] = useState(false);
  const [isSetActive, setIsSetActive] = useState(false);
  const [count, setCount] = useState(0);
  const [finalCount, setFinalCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");

  const stopLoop = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const processFrame = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const landmarker = landmarkerRef.current;

    if (!video || !canvas || !landmarker) {
      return;
    }

    if (video.currentTime !== lastVideoTimeRef.current) {
      const result = landmarker.detectForVideo(video, performance.now());
      const points = result.landmarks[0] as Landmark[] | undefined;
      drawPose(canvas, video, points);

      const nextPhase = points ? getShoulderPressPhase(points) : null;
      if (!nextPhase) {
        upFramesRef.current = 0;
        downFramesRef.current = 0;
      } else {
        if (nextPhase === "up") {
          upFramesRef.current += 1;
          downFramesRef.current = 0;
        } else if (nextPhase === "down") {
          downFramesRef.current += 1;
          upFramesRef.current = 0;
        } else {
          upFramesRef.current = 0;
          downFramesRef.current = 0;
        }

        const stablePhase =
          upFramesRef.current >= 2
            ? "up"
            : downFramesRef.current >= 2
              ? "down"
              : nextPhase;

        phaseRef.current = stablePhase;

        if (isSetActiveRef.current) {
          if (stablePhase === "down") {
            readyForPressRef.current = true;
          }

          if (readyForPressRef.current && upFramesRef.current >= 2) {
            readyForPressRef.current = false;
            countRef.current += 1;
            setCount(countRef.current);
          }
        }
      }

      lastVideoTimeRef.current = video.currentTime;
    }

    rafRef.current = requestAnimationFrame(processFrame);
  }, []);

  useEffect(() => {
    return () => {
      stopLoop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      landmarkerRef.current?.close();
    };
  }, [stopLoop]);

  async function startCamera() {
    if (isCameraReady) {
      return true;
    }

    setError(null);
    setIsBooting(true);
    try {
      const vision = await FilesetResolver.forVisionTasks(VISION_WASM_URL);
      landmarkerRef.current = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: POSE_MODEL_URL,
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numPoses: 1,
        minPoseDetectionConfidence: 0.55,
        minPosePresenceConfidence: 0.55,
        minTrackingConfidence: 0.55,
      });

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;

      const video = videoRef.current;
      if (!video) {
        throw new Error("Video element is not ready.");
      }

      video.srcObject = stream;
      await video.play();
      setIsCameraReady(true);
      processFrame();
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not start the camera or pose model.",
      );
      return false;
    } finally {
      setIsBooting(false);
    }
  }

  function startSet() {
    countRef.current = 0;
    setCount(0);
    setFinalCount(null);
    setSaveState("idle");
    setIsSetActive(true);
    isSetActiveRef.current = true;
    readyForPressRef.current = phaseRef.current === "down";
    upFramesRef.current = 0;
    downFramesRef.current = 0;
    startTimeRef.current = new Date();
  }

  async function finishSet() {
    setIsSetActive(false);
    isSetActiveRef.current = false;
    setFinalCount(countRef.current);

    if (!isInstantConfigured || !startTimeRef.current) {
      return;
    }

    setSaveState("saving");
    const endedAt = new Date();
    const startedAt = startTimeRef.current;
    const durationSeconds = Math.max(
      1,
      Math.round((endedAt.getTime() - startedAt.getTime()) / 1000),
    );

    try {
      await db.transact(
        db.tx.workoutSets[id()].update({
          exercise: "Shoulder Press",
          reps: countRef.current,
          startedAt,
          endedAt,
          durationSeconds,
          createdAt: new Date(),
        }),
      );
      setSaveState("saved");
      startTimeRef.current = null;
    } catch {
      setSaveState("error");
    }
  }

  async function handleStart() {
    const cameraStarted = await startCamera();
    if (cameraStarted) {
      startSet();
    }
  }

  const actionLabel = isSetActive
    ? "End"
    : saveState === "saving"
      ? "Saving"
      : "Start";

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-5 px-4 py-5">
      <h1 className="text-center text-3xl font-semibold tracking-tight sm:text-5xl">
        Skwat
      </h1>

      <section className="flex flex-1 flex-col items-center justify-center gap-5">
        <div className="relative w-full overflow-hidden rounded-lg border bg-black shadow-2xl shadow-black/40">
          <div className="relative aspect-[3/4] w-full sm:aspect-video">
            <video
              ref={videoRef}
              className="absolute inset-0 size-full scale-x-[-1] object-cover"
              playsInline
              muted
            />
            <canvas
              ref={canvasRef}
              className="absolute inset-0 size-full scale-x-[-1] object-cover"
            />
            {!isCameraReady && (
              <div className="absolute inset-0 bg-black" />
            )}
            {isSetActive && (
              <div className="absolute left-1/2 top-5 -translate-x-1/2 rounded-lg bg-black/55 px-6 py-3 text-center backdrop-blur">
                <div className="text-7xl font-semibold leading-none text-primary sm:text-8xl">
                  {count}
                </div>
              </div>
            )}
          </div>
        </div>

        {finalCount !== null && !isSetActive && (
          <div className="text-center">
            <div className="text-sm text-muted-foreground">Final</div>
            <div className="text-6xl font-semibold leading-none text-primary">
              {finalCount}
            </div>
          </div>
        )}

        <Button
          className="h-12 min-w-40 text-base"
          size="lg"
          variant={isSetActive ? "destructive" : "default"}
          onClick={isSetActive ? finishSet : handleStart}
          disabled={isBooting || saveState === "saving"}
        >
          {isBooting || saveState === "saving" ? (
            <Loader2 className="animate-spin" />
          ) : null}
          {actionLabel}
        </Button>

        {error && (
          <p className="max-w-md text-center text-sm text-red-200">{error}</p>
        )}
        {saveState === "error" && (
          <p className="max-w-md text-center text-sm text-red-200">
            Could not save the set.
          </p>
        )}
      </section>
    </main>
  );
}
