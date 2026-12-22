import { env } from "./src/config/env.js";

const password = decodeURIComponent(new URL(env.DATABASE_URL).password);

console.log({
  hasLeadingWhitespace: password !== password.trimStart(),
  hasTrailingWhitespace: password !== password.trimEnd(),
});
