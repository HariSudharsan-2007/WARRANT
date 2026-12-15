import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../schemas");
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const load = (n) => ajv.compile(JSON.parse(readFileSync(path.join(DIR, n), "utf8")));
const validators = {
  trace: load("trace.schema.json"),
  decision: load("decision.schema.json"),
  scope: load("approved-scope.schema.json"),
};

export function validate(kind, obj) {
  const v = validators[kind];
  if (!v(obj)) {
    const msg = v.errors.map((e) => `${e.instancePath || "/"} ${e.message}`).join("; ");
    throw new Error(`invalid ${kind}: ${msg}`);
  }
  return obj;
}
