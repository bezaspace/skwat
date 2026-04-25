import { init } from "@instantdb/react";
import schema from "@/instant.schema";

export const isInstantConfigured = Boolean(
  process.env.NEXT_PUBLIC_INSTANT_APP_ID &&
    process.env.NEXT_PUBLIC_INSTANT_APP_ID !== "your_instant_app_id_here",
);

export const db = init({
  appId: process.env.NEXT_PUBLIC_INSTANT_APP_ID || "missing-instant-app-id",
  schema,
  useDateObjects: true,
});
