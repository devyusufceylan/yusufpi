// The terminal edition of the YunusPi logo: a rat head biting a pie marked with pi,
// drawn as square pixels (two to a character cell) in the logo's own colours.
import chalk from "chalk";

const COLORS = {
    H: "#b3a4d8", L: "#d9d0f3", S: "#8a77b5", r: "#c35e8a", D: "#180a21",
    E: "#52dfd0", N: "#e5739a", T: "#fff4da", P: "#f2b544", C: "#cb8326", I: "#6c1843",
    h: "#56447a", // the far ear, behind the head
};
// Details that become holes in the silhouette when the terminal has no colour.
const CUT_OUT = "DEI";
const PIXELS = [
    "......HHHH..hh..............",
    "....HHHrrHHhhh..............",
    "....HHrrrrHHLLL.............",
    "....HHrrrrHLLLLLL...........",
    ".....HHrrHHHHLLLLLL.........",
    "....HHHHHHHDDDDDHLLLLL......",
    "....HHHHHHHHDEEDHHHHLLLLNN..",
    "...HHHHHHHHHHDDHHHHHHHHHNNN.",
    "...HHHHHHHHHHHHHHHHHHHHHNN..",
    "...HHHHHHHHHHHHHLLLLLLL.....",
    "..HHHHHHHHHHHHHL.TT.........",
    "..HHHHHHHHHHHHPPPTTPPPPPP...",
    "..HHHHHHHHHHHPPPPPTPPPPPPP..",
    ".HHHHHHHHHHHPPPIIIIIIIPPPPP.",
    ".SSHHHHHHHSSPPPPPIPPIPPPPPP.",
    ".SSSSSHSSSSSPPPPPIPPIPPPPPC.",
    "SSSSSSSSSSS..CPPIPPPIIPPPCC.",
    "SSSSSSSSS......CCPPPPPPCC...",
];
export const RAT_MASCOT_FRAMES = 16;
export const RAT_MASCOT_WIDTH = PIXELS[0].length;

/** One animation frame: the rat blinks, bites down and drops a crumb. */
export function renderRatMascot(frame = 0) {
    const index = ((Math.trunc(Number.isFinite(frame) ? frame : 0) % RAT_MASCOT_FRAMES) + RAT_MASCOT_FRAMES) % RAT_MASCOT_FRAMES;
    const grid = PIXELS.map((row) => [...row]);
    if (index === 7 || index === 8)
        grid[6].splice(13, 2, "D", "D");
    if (index === 3 || index === 4 || index === 11 || index === 12)
        grid[12].splice(17, 2, "T", "T");
    if (index === 4 || index === 5 || index === 12 || index === 13)
        grid[index % 2 ? 17 : 16][27] = "C";
    const colorAt = (y, x) => {
        const key = grid[y][x];
        return key === "." || (!chalk.level && CUT_OUT.includes(key)) ? undefined : COLORS[key];
    };
    const lines = [];
    for (let y = 0; y < grid.length; y += 2) {
        let line = "";
        for (let x = 0; x < RAT_MASCOT_WIDTH; x++) {
            const top = colorAt(y, x);
            const bottom = colorAt(y + 1, x);
            if (!top && !bottom)
                line += " ";
            else if (!top)
                line += chalk.hex(bottom)("▄");
            else if (!bottom)
                line += chalk.hex(top)("▀");
            else if (top === bottom)
                line += chalk.hex(top)("█");
            else
                line += chalk.hex(top).bgHex(bottom)("▀");
        }
        lines.push(line);
    }
    return lines.join("\n");
}
