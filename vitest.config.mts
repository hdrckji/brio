import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Base réservée aux tests : elle est vidée avant chaque test, jamais celle de DATABASE_URL.
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || "postgresql://brio:brio@localhost:5432/brio_test";

export default defineConfig({
  resolve: {
    alias: {
      "@": path("./src"),
      // « server-only » refuse d'être chargé hors de Next : module vide pendant les tests.
      "server-only": path("./tests/helpers/empty.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    globalSetup: "./tests/helpers/global-setup.ts",
    // Tous les fichiers partagent la même base : un fichier à la fois.
    fileParallelism: false,
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      APP_TIMEZONE: "Europe/Paris",
      APP_URL: "https://boutique.test",
      SESSION_SECRET: "secret-de-test",
      ADMIN_PASSWORD: "mot-de-passe-de-test",
      STRIPE_SECRET_KEY: "",
      SMTP_HOST: "",
    },
  },
});
