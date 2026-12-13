// Simpan status mode bot secara sederhana di file JSON
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { getFile } from "../../app/utils/data.js";

const FILE = getFile("settings.json");

export const getBotMode = () => {
  if (!existsSync(FILE)) return "public";
  try {
    const data = JSON.parse(readFileSync(FILE, "utf-8"));
    return data.mode || "public";
  } catch {
    return "public";
  }
};

export const setBotMode = (mode) => {
  writeFileSync(FILE, JSON.stringify({ mode }));
};
