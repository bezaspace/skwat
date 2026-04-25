# Skwat

A very small dark-themed Next.js app that counts shoulder press reps in the browser with Google MediaPipe Pose Landmarker and saves finished sets to InstantDB.

## Setup

```bash
npm install
cp .env.example .env.local
```

Set `NEXT_PUBLIC_INSTANT_APP_ID` in `.env.local`.

```bash
npx instant-cli@latest push schema
npx instant-cli@latest push perms
npm run dev
```

Open `http://localhost:3000`.

## v1 behavior

- MediaPipe runs in the browser using the front camera.
- The app counts one exercise: shoulder press.
- A rep is counted after the hands move overhead and return to the rack position.
- InstantDB is written only when the set is finished.
- No video frames are stored.
