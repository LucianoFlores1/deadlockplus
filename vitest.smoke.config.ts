import { defineConfig } from "vitest/config";

// Prueba contra la API real (red). No forma parte de `pnpm test`.
export default defineConfig({
  test: { include: ["smoke/**/*.smoke.ts"], testTimeout: 180_000 },
});
