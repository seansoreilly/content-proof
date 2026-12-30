import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = [
  {
    // `eslint .` walks the whole checkout, unlike the old `next lint`, so skip
    // build output, dependencies, and sibling git worktrees under .claude/.
    ignores: [
      "**/.next/**",
      "**/out/**",
      "**/node_modules/**",
      "**/next-env.d.ts",
      ".claude/**",
      "*.config.js",
    ],
  },
  ...nextVitals,
  ...nextTs,
  {
    // New in eslint-plugin-react-hooks 7 (via eslint-config-next 16). Existing
    // effects set state on mount (client-only values); keep as a warning until
    // they are reworked rather than failing the lint gate.
    rules: { "react-hooks/set-state-in-effect": "warn" },
  },
];

export default eslintConfig;
