import { onTestFinished } from "vitest";
import { createDatabase } from "../state/database.js";

export function testDatabase() {
  const db = createDatabase(":memory:");
  onTestFinished(() => db.close());
  return db;
}
