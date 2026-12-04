// Parses the shipped .LUA files with luaparse (Lua 5.3). No Cheat Engine needed.
const fs = require("fs");
const path = require("path");
const luaparse = require("luaparse");

const repoRoot = path.join(__dirname, "..");

const FILES = [
  "UEInfoScanner.LUA",
  "UEAPIPreflightSelfTest.LUA",
  "UEInfoStructureDissect.LUA",
  "tests/autorun/preflight_driver.lua",
  "tests/autorun/run_on_game.lua",
];

function read(name) {
  return fs.readFileSync(path.join(repoRoot, name), "utf8");
}

function parseFile(name) {
  luaparse.parse(read(name), { luaVersion: "5.3" });
}

function main() {
  let failed = 0;
  for (const name of FILES) {
    try {
      parseFile(name);
      console.log(`parse ${name}: OK`);
    } catch (e) {
      failed++;
      console.log(`parse ${name}: FAIL ${e.message}`);
    }
  }
  if (failed) process.exit(1);
}

module.exports = { FILES, read, parseFile, repoRoot };

if (require.main === module) main();
