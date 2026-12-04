#!/usr/bin/env node
import { cpSync } from "node:fs";

// Claude Code reads .claude/skills; Codex, Cursor, Gemini CLI and OpenCode read .agents/skills.
const targets = [".claude/skills/pulsify", ".agents/skills/pulsify"];

if (process.argv[2] !== "skill") {
	console.log(`Usage: npx pulsify-core skill

Copies the Pulsify agent skill into ${targets.join(" and ")} of this directory.
Run it again after an upgrade to refresh the skill.`);
	process.exit(process.argv.length > 2 && process.argv[2] !== "--help" ? 1 : 0);
}

for (const target of targets) {
	cpSync(new URL("../skills/pulsify", import.meta.url), target, {
		recursive: true,
	});
	console.log(`Wrote ${target}/SKILL.md`);
}
