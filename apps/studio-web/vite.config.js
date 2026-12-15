import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
export default defineConfig({
  plugins:[{name:"studio-sdk",generateBundle(){
    for (const fileName of ["viewer.js","reidom.js"])
      this.emitFile({type:"asset",fileName,source:readFileSync(new URL("./src/host/"+fileName,import.meta.url))});
  }}],
  build: { rollupOptions: { input: { studio: "index.html", practice: "practice.html" } } }
});
