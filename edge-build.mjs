// Explicit public-file manifest: never deploy server sources, env files,
// credentials, tests, SQL migrations, private data, or node_modules.
import {readFile,writeFile,copyFile,mkdir,rm} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=path.dirname(fileURLToPath(import.meta.url));
const out=path.join(root,"dist-edge");
const version=JSON.parse(await readFile(path.join(root,"package.json"),"utf8")).version;
const files=[
  ["index.html","index.html"],["sw.js","sw.js"],
  ["node_modules/markdown-it/dist/browser/markdown-it.umd.min.js","vendor/markdown-it.js"],
  ["coding-workspace.mjs","vendor/coding-workspace.mjs"],
  ["document-artifacts.mjs","vendor/document-artifacts.mjs"],
  ["pdf-font-data.mjs","vendor/pdf-font-data.mjs"],
  ["request-policy.mjs","vendor/request-policy.mjs"],
  ["voice-session.mjs","vendor/voice-session.mjs"],
  ["LICENSE","licenses/my-ai.txt"],
  ["node_modules/markdown-it/LICENSE","licenses/markdown-it.txt"]
];
await rm(out,{recursive:true,force:true});
for(const [source,target] of files){
  const dest=path.join(out,target);
  await mkdir(path.dirname(dest),{recursive:true});
  await copyFile(path.join(root,source),dest);
}
const csp="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; frame-src 'self'";
const headers=`/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin
  Permissions-Policy: camera=(), microphone=(self), geolocation=(), payment=(), usb=()
  Strict-Transport-Security: max-age=31536000
  Content-Security-Policy: ${csp}
  X-My-AI-Release: ${version}
  Cache-Control: no-cache, must-revalidate
/sw.js
  Content-Type: application/javascript; charset=utf-8
/vendor/*.mjs
  Content-Type: application/javascript; charset=utf-8
/vendor/markdown-it.js
  Content-Type: application/javascript; charset=utf-8
`;
await writeFile(path.join(out,"_headers"),headers);
console.log("Built public edge assets for",version,"with",files.length,"allowlisted files");
