import { execFileSync } from "node:child_process";

/** Avant tous les tests : vérifie qu'on vise bien une base de test, puis applique les migrations. */
export default function setup() {
  const url = process.env.TEST_DATABASE_URL || "postgresql://brio:brio@localhost:5432/brio_test";
  const name = new URL(url).pathname.slice(1);
  if (!name.includes("test"))
    throw new Error(`TEST_DATABASE_URL vise la base « ${name} » : les tests vident la base, son nom doit contenir « test ».`);
  execFileSync("npx", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
}
