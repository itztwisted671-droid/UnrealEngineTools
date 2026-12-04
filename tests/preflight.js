// Runs UEAPIPreflightSelfTest.LUA and the UEInfoScanner.LUA pre-flight block
// under fengari (a Lua VM in JS) with mocked Cheat Engine globals, so the
// claims in PREFLIGHT_VERIFY.md can be reproduced without Cheat Engine.
// Run it with ./run.sh; SHOW=1 node preflight.js also prints each scenario's output.
// ./run.sh parses with syntax.js first and passes --skip-parse so the parse
// lines do not print twice; on its own this file parses its inputs itself.
const { read, parseFile } = require("./syntax");

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require("fengari");

const errText = (L) => {
  const bytes = lua.lua_tostring(L, -1);
  if (bytes) return to_jsstring(bytes);
  return "(unprintable error)";
};

const scannerText = read("UEInfoScanner.LUA");
const selfTest = read("UEAPIPreflightSelfTest.LUA");
const dissectSource = read("UEInfoStructureDissect.LUA");

if (!process.argv.includes("--skip-parse")) {
  for (const name of ["UEInfoScanner.LUA", "UEAPIPreflightSelfTest.LUA"]) {
    try {
      parseFile(name);
      console.log(`parse ${name}: OK`);
    } catch (e) {
      console.log(`parse ${name}: FAIL ${e.message}`);
      process.exit(1);
    }
  }
}

const start = scannerText.indexOf("UEAPIPreflightNeeds={");
const end = scannerText.indexOf("local debugUEInfoScanner");
if (start < 0 || end <= start) throw new Error("cannot slice pre-flight block");
const preflight = scannerText.slice(start, end);
if (!/function CheckUEAPIStatus/.test(preflight)) throw new Error("status API missing from slice");
if (/DoNotAutoExpand'/.test(preflight.split("dissect=")[1].split("}")[0])) {
  throw new Error("DoNotAutoExpand is back in the dissect needs list");
}

const preamble = `
local __out = {}
function print(...)
  local parts = {}
  for i = 1, select('#', ...) do parts[i] = tostring((select(i, ...))) end
  __out[#__out + 1] = table.concat(parts, ' ')
end
function __report() return table.concat(__out, '\\n') end
__dialogs = {}
mtError = 1
mbOK = 2
function messageDialog(msg, kind, buttons)
  __dialogs[#__dialogs + 1] = tostring(msg)
  return 1
end
`;

function runLua(code) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const buf = lauxlib.luaL_loadstring(L, to_luastring(code));
  if (buf !== lua.LUA_OK) {
    return { ok: false, err: errText(L) };
  }
  const rc = lua.lua_pcall(L, 0, 0, 0);
  if (rc !== lua.LUA_OK) {
    return { ok: false, err: errText(L) };
  }
  const get = (name) => {
    lua.lua_getglobal(L, name);
    let v = null;
    if (!lua.lua_isnil(L, -1)) {
      if (lua.lua_type(L, -1) === lua.LUA_TBOOLEAN) v = lua.lua_toboolean(L, -1);
      else v = to_jsstring(lua.lua_tostring(L, -1));
    }
    lua.lua_pop(L, 1);
    return v;
  };
  return { ok: true, out: get("__report_string") || "", get, L };
}

const strictMock = `
local function strict(t)
  return setmetatable(t, {
    __index = function(_, k) error('Unknown member ' .. tostring(k)) end,
    __newindex = function(_, k) error('Unknown property ' .. tostring(k)) end,
  })
end
`;

// three names are required: enumSectionsOfModule, registerStructureDissectOverride2, getElementByOffsetExact.
// DoNotAutoExpand is still probed (dna) but is not part of any guard's list.
const scenarios = [
  {
    name: "all checked APIs present, property probe also present",
    mock: `${strictMock}
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function getCEVersion() return 7.6 end
function createStructure(name)
  local s = { getElementByOffsetExact = function() return 0 end, destroy = function() end }
  s.addElement = function() return strict({ DoNotAutoExpand = true }) end
  return strict(s)
end`,
    expect: { status: { r: "present", e: "present", g: "present" }, scanner: true, dissect: true, dna: "present", rowCount: 3, rowStates: ["present", "present", "present"] },
  },
  {
    name: "createStructure throws -> member row unknown, no refusal",
    mock: `
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name) error('cannot create a structure') end`,
    expect: { status: { r: "present", e: "present", g: "unknown" }, scanner: true, dissect: true, dna: "unknown", rowCount: 3, verdict: "ok, unknown", dialogs: 0, okCustom: true },
  },
  {
    name: "addElement throws -> property unknown, guard unaffected",
    mock: `${strictMock}
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name)
  local s = { getElementByOffsetExact = function() return 0 end, destroy = function() end }
  s.addElement = function() error('no elements here') end
  return strict(s)
end`,
    expect: { status: { g: "present" }, dissect: true, dna: "unknown", rowCount: 3, verdict: "UEInfoStructureDissect guard: ok" },
  },
  {
    name: "property write accepted for any name -> guard unaffected",
    mock: `
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name)
  local s = { getElementByOffsetExact = function() return 0 end, destroy = function() end }
  s.addElement = function() return {} end
  return s
end`,
    expect: { status: { g: "present" }, dissect: true, dna: "unknown", rowCount: 3, verdict: "UEInfoStructureDissect guard: ok" },
  },
  {
    name: "member read raises with the member name -> missing",
    mock: `${strictMock}
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name)
  local s = { destroy = function() end }
  s.addElement = function() return strict({ DoNotAutoExpand = true }) end
  return strict(s)
end`,
    expect: { status: { g: "missing" }, dissect: false, messageIncludes: "missing: getElementByOffsetExact", verdict: "reports missing getElementByOffsetExact", dna: "present" },
  },
  {
    name: "member read raises with an unrelated error -> unknown",
    mock: `
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name)
  local e = setmetatable({ DoNotAutoExpand = true }, { __newindex = function() error('nope') end })
  local s = { destroy = function() end }
  function s.addElement() return e end
  return setmetatable(s, {
    __index = function(_, k)
      if k == 'getElementByOffsetExact' then error('boom') end
      error('Unknown member ' .. tostring(k))
    end,
  })
end`,
    expect: { status: { g: "unknown" }, dissect: true, dna: "present", verdict: "ok, unknown" },
  },
  {
    name: "property write raises with the property name -> probe missing, guard unaffected",
    mock: `${strictMock}
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name)
  local s = { getElementByOffsetExact = function() return 0 end, destroy = function() end }
  s.addElement = function() return strict({}) end
  return strict(s)
end`,
    expect: { status: { r: "present", e: "present", g: "present" }, dissect: true, dna: "missing", rowCount: 3, verdict: "UEInfoStructureDissect guard: ok" },
  },
  {
    name: "property write raises with an unrelated error -> probe unknown",
    mock: `${strictMock}
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name)
  local s = { getElementByOffsetExact = function() return 0 end, destroy = function() end }
  s.addElement = function() return setmetatable({}, { __newindex = function() error('disk on fire') end }) end
  return strict(s)
end`,
    expect: { status: { g: "present" }, dissect: true, dna: "unknown", verdict: "UEInfoStructureDissect guard: ok" },
  },
  {
    name: "globals nil -> missing, still refuses",
    mock: `
function createStructure(name)
  local s = { getElementByOffsetExact = function() return 0 end, destroy = function() end }
  s.addElement = function() return setmetatable({ DoNotAutoExpand = true }, { __newindex = function() error('nope') end }) end
  return s
end`,
    expect: { status: { r: "missing", e: "missing", g: "present" }, scanner: false, messageIncludes: "registerStructureDissectOverride2", dialogs: 1, dialogIncludes: "enumSectionsOfModule", okCustom: true, dna: "present" },
  },
];

let failures = 0;
const check = (name, cond, detail) => {
  if (!cond) {
    failures++;
    console.log(`  FAIL ${name}${detail ? " -> " + detail : ""}`);
  }
};

for (const sc of scenarios) {
  const code =
    preamble +
    sc.mock +
    "\n" +
    preflight +
    `
local chunk = assert(load([==[${selfTest}]==], '=(selftest)'))
chunk()
__report_string = __report()
__status = {}
for _, n in ipairs({'registerStructureDissectOverride2','enumSectionsOfModule','getElementByOffsetExact','DoNotAutoExpand'}) do
  __status[n] = CheckUEAPIStatus(n)
end
__dna = CheckUEAPIStatus('DoNotAutoExpand')
__okDissect, __msgDissect = CheckUEAPIPreflight(UEAPIPreflightNeeds.dissect)
__okScanner, __msgScanner = CheckUEAPIPreflight(UEAPIPreflightNeeds.scanner)
__okCustom = CheckUEAPIPreflight({'getElementByOffsetExact'})
__dialogCount = tostring(#__dialogs)
__dialogText = table.concat(__dialogs, '|')
__needsDissect = table.concat(UEAPIPreflightNeeds.dissect, ',')
`;
  const r = runLua(code);
  if (!r.ok) {
    failures++;
    console.log(`SCENARIO ${sc.name}: LUA ERROR ${r.err}`);
    continue;
  }
  const out = r.out;
  const rows = out.split("\n").filter((l) => /^\s{2}\S+\s+(present|MISSING|unknown)$/.test(l));
  const bad = [];

  check(`${sc.name}: needs list`, (r.get("__needsDissect") || "").indexOf("DoNotAutoExpand") === -1, r.get("__needsDissect"));

  for (const [short, want] of Object.entries(sc.expect.status || {})) {
    const full = {
      r: "registerStructureDissectOverride2",
      e: "enumSectionsOfModule",
      g: "getElementByOffsetExact",
      d: "DoNotAutoExpand",
    }[short];
    const rowLine = rows.find((l) => l.trim().startsWith(full));
    const gotState = rowLine ? rowLine.trim().split(/\s+/).pop() : "(no row)";
    const shown = want === "present" ? "present" : want === "missing" ? "MISSING" : "unknown";
    if (gotState !== shown) bad.push(`${full}=${gotState} want ${shown}`);
  }
  if (sc.expect.dna !== undefined) {
    const dna = r.get("__dna");
    if (dna !== sc.expect.dna) bad.push(`DoNotAutoExpand probe=${dna} want ${sc.expect.dna}`);
  }
  if (sc.expect.dissect !== undefined && r.get("__okDissect") !== sc.expect.dissect) bad.push(`dissect guard=${r.get("__okDissect")} want ${sc.expect.dissect}`);
  if (sc.expect.scanner !== undefined && r.get("__okScanner") !== sc.expect.scanner) bad.push(`scanner guard=${r.get("__okScanner")} want ${sc.expect.scanner}`);
  if (sc.expect.dialogs !== undefined && Number(r.get("__dialogCount")) !== sc.expect.dialogs) bad.push(`dialogs=${r.get("__dialogCount")} want ${sc.expect.dialogs}`);
  if (sc.expect.dialogIncludes && !(r.get("__dialogText") || "").includes(sc.expect.dialogIncludes)) bad.push(`dialog text lacks "${sc.expect.dialogIncludes}"`);
  if (sc.expect.okCustom !== undefined && r.get("__okCustom") !== sc.expect.okCustom) bad.push(`custom list guard=${r.get("__okCustom")} want ${sc.expect.okCustom}`);
  if (sc.expect.verdict && !out.includes(sc.expect.verdict)) bad.push(`missing verdict text "${sc.expect.verdict}"`);
  if (sc.expect.messageIncludes) {
    const msg = (r.get("__msgDissect") || "") + (r.get("__msgScanner") || "");
    if (!msg.includes(sc.expect.messageIncludes)) bad.push(`message lacks "${sc.expect.messageIncludes}" (${msg})`);
  }
  if (sc.expect.rowCount !== undefined && rows.length !== sc.expect.rowCount) bad.push(`${rows.length} rows, want ${sc.expect.rowCount}`);
  if (sc.expect.rowStates) {
    const got = rows.map((l) => l.trim().split(/\s+/).pop());
    if (got.join(",") !== sc.expect.rowStates.join(",")) bad.push(`row states ${got.join(",")} want ${sc.expect.rowStates.join(",")}`);
  }
  if (!out.includes("DoNotAutoExpand is set best-effort")) bad.push("advisory line missing from self-test output");

  if (bad.length) {
    failures++;
    console.log(`SCENARIO ${sc.name}: FAIL`);
    bad.forEach((b) => console.log("   " + b));
    console.log(out.replace(/^/gm, "   | "));
  } else {
    console.log(`SCENARIO ${sc.name}: ok`);
    if (process.env.SHOW) console.log(out.replace(/^/gm, "   | "));
  }
}

// older scanner: no CheckUEAPIStatus, table only
{
  const code =
    preamble +
    `
UEAPIPreflightNeeds = { scanner = {'enumSectionsOfModule'}, dissect = {'getElementByOffsetExact'} }
local chunk = assert(load([==[${selfTest}]==], '=(selftest)'))
chunk()
__report_string = __report()
`;
  const r = runLua(code.replace("UEAPIPreflightNeeds = {", "UEAPIPreflightNeeds={"));
  if (!r.ok) {
    failures++;
    console.log("SCENARIO older scanner: LUA ERROR " + r.err);
  } else if (!r.out.includes("does not provide CheckUEAPIStatus")) {
    failures++;
    console.log("SCENARIO older scanner: FAIL");
    console.log(r.out);
  } else {
    console.log("SCENARIO older scanner (no status API): ok");
  }
}

// nothing loaded: the self-test says so instead of reporting rows it cannot know
{
  const code =
    preamble +
    `
local chunk = assert(load([==[${selfTest}]==], '=(selftest)'))
chunk()
__report_string = __report()
`;
  const r = runLua(code);
  const bad = [];
  if (!r.ok) {
    bad.push("lua error " + r.err);
  } else {
    const rows = r.out.split("\n").filter((l) => /^\s{2}\S+\s+(present|MISSING|unknown)$/.test(l));
    if (!r.out.includes("UEAPIPreflightNeeds is not loaded")) bad.push("no not-loaded line");
    if (!r.out.includes("dofile('C:/path/to/UnrealEngineTools/UEInfoScanner.LUA')")) bad.push("no dofile hint");
    if (rows.length !== 0) bad.push(`${rows.length} rows printed, want 0`);
    if (r.out.includes("DoNotAutoExpand is set best-effort")) bad.push("advisory printed after the stop");
  }
  if (bad.length) {
    failures++;
    console.log("SCENARIO scanner not loaded: FAIL");
    bad.forEach((b) => console.log("   " + b));
    if (r.ok) console.log(r.out.replace(/^/gm, "   | "));
  } else {
    console.log("SCENARIO scanner not loaded (message, no rows): ok");
    if (process.env.SHOW) console.log(r.out.replace(/^/gm, "   | "));
  }
}

// probe runs once: createStructure counted across several calls
{
  const code =
    preamble +
    `
__created = 0
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name)
  __created = __created + 1
  local s = { getElementByOffsetExact = function() return 0 end, destroy = function() end }
  s.addElement = function() return setmetatable({ DoNotAutoExpand = true }, { __newindex = function() error('nope') end }) end
  return s
end
` +
    preflight +
    `
CheckUEAPIStatus('enumSectionsOfModule')
CheckUEAPIStatus('DoNotAutoExpand')
CheckUEAPIPreflight(UEAPIPreflightNeeds.dissect)
CheckUEAPIPreflight(UEAPIPreflightNeeds.scanner)
__report_string = tostring(__created)
`;
  const r = runLua(code);
  const created = r.ok ? Number(r.out) : -1;
  if (created !== 1) {
    failures++;
    console.log(`SCENARIO probe cached: FAIL createStructure called ${created} times (want 1)`);
  } else {
    console.log("SCENARIO probe cached: ok (1 structure for 4 checks)");
  }
}

// the cache lives in the block, so reloading it re-probes: niling an API between
// two loads of the same source must show up in the second load and not the first
{
  const code =
    preamble +
    `
__created = 0
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name)
  __created = __created + 1
  local s = { getElementByOffsetExact = function() return 0 end, destroy = function() end }
  s.addElement = function() return setmetatable({ DoNotAutoExpand = true }, { __newindex = function() error('nope') end }) end
  return s
end
local __source = [==[${preflight}]==]
local first = assert(load(__source, '=preflight'))
first()
__load1 = __created
CheckUEAPIStatus('enumSectionsOfModule')
CheckUEAPIPreflight(UEAPIPreflightNeeds.dissect)
CheckUEAPIPreflight(UEAPIPreflightNeeds.scanner)
__calls = __created
enumSectionsOfModule = nil
local second = assert(load(__source, '=preflight'))
second()
__load2 = __created
__state = CheckUEAPIStatus('enumSectionsOfModule')
__reloadCall = __created
__report_string = table.concat({__load1, __calls, __load2, __reloadCall, __state, #__dialogs}, ' ')
`;
  const r = runLua(code);
  const want = "1 1 2 2 missing 1";
  const got = r.ok ? String(r.out || "").trim() : "(lua error " + r.err + ")";
  if (got !== want) {
    failures++;
    console.log("SCENARIO reload re-probes, calls do not: FAIL");
    console.log(`   probes/loads/status/dialogs: ${got}, want ${want}`);
  } else {
    console.log("SCENARIO reload re-probes, calls do not: ok (1 probe for 3 calls, 2 after reload)");
  }
}

// the re-dofile advice: niling an API leaves the self-test's rows alone until the
// block is reloaded, and the reloaded block makes the next run read MISSING
{
  const code =
    preamble +
    `
__created = 0
function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name)
  __created = __created + 1
  local s = { getElementByOffsetExact = function() return 0 end, destroy = function() end }
  s.addElement = function() return setmetatable({ DoNotAutoExpand = true }, { __newindex = function() error('nope') end }) end
  return s
end
local block = assert(load([==[${preflight}]==], '=preflight'))
block()
local selftest = assert(load([==[${selfTest}]==], '=(selftest)'))
selftest()
enumSectionsOfModule = nil
selftest()
block = assert(load([==[${preflight}]==], '=preflight'))
block()
selftest()
__report_string = __report() .. '\\nDIALOGS=' .. #__dialogs
`;
  const r = runLua(code);
  const bad = [];
  let states = [];
  if (!r.ok) {
    bad.push("lua error " + r.err);
  } else {
    const runs = String(r.out).split("UE API pre-flight self-test").slice(1);
    if (runs.length !== 3) bad.push(`${runs.length} self-test runs, want 3`);
    states = runs.map((run) => {
      const m = run.match(/enumSectionsOfModule\s+([A-Za-z]+)/);
      return m ? m[1] : "(no row)";
    });
    if (states.join(",") !== "present,present,MISSING") bad.push(`rows ${states.join(",")} want present,present,MISSING`);
    if (!r.out.includes("UEInfoScanner guard: reports missing enumSectionsOfModule")) bad.push("reloaded guard verdict missing");
    if (!r.out.includes("DIALOGS=1")) bad.push("wanted exactly the reload's dialog: " + (String(r.out).match(/DIALOGS=\d+/) || "(none)"));
  }
  if (bad.length) {
    failures++;
    console.log("SCENARIO re-dofile makes the next self-test read MISSING: FAIL");
    bad.forEach((b) => console.log("   " + b));
    if (r.ok) console.log(String(r.out).replace(/^/gm, "   | "));
  } else {
    console.log("SCENARIO re-dofile makes the next self-test read MISSING: ok (present, present, MISSING)");
  }
}

// a needs entry with no probe row is an error, not an unknown row
{
  const code =
    preamble +
    `function registerStructureDissectOverride2() end
function enumSectionsOfModule() return {} end
function createStructure(name)
  local s = { getElementByOffsetExact = function() return 0 end, destroy = function() end }
  s.addElement = function() return setmetatable({ DoNotAutoExpand = true }, { __newindex = function() error('nope') end }) end
  return s
end
` +
    preflight +
    `
table.insert(UEAPIPreflightNeeds.dissect, 'noSuchAPI')
__okUnprobed, __msgUnprobed = CheckUEAPIPreflight(UEAPIPreflightNeeds.dissect)
local chunk = assert(load([==[${selfTest}]==], '=(selftest)'))
chunk()
__report_string = __report()
`;
  const r = runLua(code);
  const bad = [];
  let rows = [];
  if (!r.ok) bad.push("lua error " + r.err);
  else {
    rows = r.out.split("\n").filter((l) => /^\s{2}\S+\s+(present|MISSING|unknown)$/.test(l));
    if (!r.out.includes("ERROR: no probe in UEInfoScanner.LUA for: noSuchAPI")) bad.push("no error line");
    if (rows.length !== 0) bad.push(`${rows.length} rows printed, want 0`);
    if (r.out.includes("DoNotAutoExpand is set best-effort")) bad.push("advisory printed after the error");
    if (r.get("__okUnprobed") !== true) bad.push("guard stopped on an unknown name: " + (r.get("__msgUnprobed") || ""));
  }
  if (bad.length) {
    failures++;
    console.log("SCENARIO unprobed needs entry: FAIL");
    bad.forEach((b) => console.log("   " + b));
    if (r.ok) console.log(r.out.replace(/^/gm, "   | "));
  } else {
    console.log("SCENARIO unprobed needs entry (error, no rows): ok");
    if (process.env.SHOW) console.log(r.out.replace(/^/gm, "   | "));
  }
}

// a scanner whose CheckUEAPIStatus returns one value cannot answer the question: stay quiet
{
  const code =
    preamble +
    preflight +
    `
table.insert(UEAPIPreflightNeeds.dissect, 'noSuchAPI')
CheckUEAPIStatus = function(name) return 'present' end
local chunk = assert(load([==[${selfTest}]==], '=(selftest)'))
chunk()
__report_string = __report()
`;
  const r = runLua(code);
  const bad = [];
  let rows = [];
  if (!r.ok) bad.push("lua error " + r.err);
  else {
    rows = r.out.split("\n").filter((l) => /^\s{2}\S+\s+(present|MISSING|unknown)$/.test(l));
    if (r.out.includes("ERROR: no probe")) bad.push("error printed for a one-value scanner");
    if (rows.length !== 4) bad.push(`${rows.length} rows, want 4`);
    if (!r.out.includes("DoNotAutoExpand is set best-effort")) bad.push("advisory missing");
  }
  if (bad.length) {
    failures++;
    console.log("SCENARIO one-value scanner: FAIL");
    bad.forEach((b) => console.log("   " + b));
    if (r.ok) console.log(r.out.replace(/^/gm, "   | "));
  } else {
    console.log("SCENARIO one-value scanner (no false error): ok");
  }
}

// the dissect guard in its own file: load UEInfoStructureDissect.LUA with mocked
// globals, call its registration entry point, and get section 4's refusal text
{
  const wantMissing =
    "This Cheat Engine build is missing: registerStructureDissectOverride2, getElementByOffsetExact. Update Cheat Engine to the latest build and reload the script.";
  const code =
    preamble +
    strictMock +
    `
function enumSectionsOfModule() return {} end
function createStructure(name)
  local s = { destroy = function() end }
  s.addElement = function() return strict({ DoNotAutoExpand = true }) end
  return strict(s)
end
` +
    preflight +
    `
local dissect = assert(load([====[${dissectSource}]====], '=(dissect)'))
dissect()
__ok, __msg = registerUEngineStructureLookupCallbacks()
__report_string = tostring(__ok) .. '|' .. tostring(__msg) .. '|' .. tostring(__dialogs[1]) .. '|' .. #__dialogs
`;
  const r = runLua(code);
  const bad = [];
  if (!r.ok) {
    bad.push("lua error " + r.err);
  } else {
    const [ok, msg, dialog, count] = String(r.out).split("|");
    if (ok !== "nil") bad.push(`returned ${ok}, want nil`);
    if (msg !== wantMissing) bad.push(`message: ${msg}`);
    if (dialog !== wantMissing) bad.push(`dialog: ${dialog}`);
    if (count !== "1") bad.push(`${count} dialogs, want 1`);
  }
  if (bad.length) {
    failures++;
    console.log("SCENARIO dissect guard refuses with section 4's text: FAIL");
    bad.forEach((b) => console.log("   " + b));
    if (r.ok) console.log(String(r.out).replace(/^/gm, "   | "));
  } else {
    console.log("SCENARIO dissect guard refuses with section 4's text: ok (nil + message, one dialog)");
  }
}

console.log(failures === 0 ? "\nALL SCENARIOS PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
