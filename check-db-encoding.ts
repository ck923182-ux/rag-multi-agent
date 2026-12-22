import { env } from "./src/config/env.js";

const password = decodeURIComponent(new URL(env.DATABASE_URL).password);

console.log({
  containsAt: password.includes("@"),
  containsHash: password.includes("#"),
  containsPercent: password.includes("%"),
  containsColon: password.includes(":"),
  containsSlash: password.includes("/"),
  containsQuestionMark: password.includes("?"),
});
