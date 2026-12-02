import assert from "node:assert/strict";
import test from "node:test";
import { RAT_MASCOT_FRAMES, RAT_MASCOT_WIDTH, renderRatMascot } from "../core/coding-agent/dist/modes/interactive/components/rat-mascot.js";

const plain = (frame) => renderRatMascot(frame).replace(/\x1b\[[0-9;]*m/g, "").split("\n");

test("every frame of the terminal logo keeps the same footprint", () => {
	for (let frame = 0; frame < RAT_MASCOT_FRAMES; frame++) {
		const lines = plain(frame);
		assert.equal(lines.length, 9, `frame ${frame}`);
		for (const line of lines) assert.equal([...line].length, RAT_MASCOT_WIDTH, `frame ${frame}`);
		for (const line of lines) assert.match(line, /^[ ▀▄█]*$/, `frame ${frame}`);
	}
});

test("a frame number outside the loop wraps around", () => {
	assert.equal(renderRatMascot(RAT_MASCOT_FRAMES + 3), renderRatMascot(3));
	assert.equal(renderRatMascot(-1), renderRatMascot(RAT_MASCOT_FRAMES - 1));
	assert.equal(renderRatMascot(Number.NaN), renderRatMascot(0));
});
