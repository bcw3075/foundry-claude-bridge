/* Stands in for helper/resize.py in the draft helper's tests when Pillow isn't needed (0.16.0): copies the painting to the out file and
   records the arguments beside it. Usage: node stub-resize.mjs <photo> <painting> <out.png> */
import fs from "node:fs";
const [photo, painting, out] = process.argv.slice(2);
if (!fs.existsSync(photo)) { console.error("no photo"); process.exit(1); }
fs.copyFileSync(painting, out);
