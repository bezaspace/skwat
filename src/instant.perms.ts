import type { InstantRules } from "@instantdb/react";

const rules = {
  workoutSets: {
    allow: {
      view: "true",
      create: "true",
      update: "false",
      delete: "false",
    },
  },
} satisfies InstantRules;

export default rules;
