import * as esbuild from "esbuild";

const watch = process.argv.includes("--watch");

/** @type {esbuild.Plugin} */
const watchLogger = {
  name: "watch-logger",
  setup(build) {
    build.onStart(() => {
      console.log("[watch] build started");
    });
    build.onEnd((result) => {
      console.log(result.errors.length ? "[watch] build failed" : "[watch] build finished");
    });
  },
};

const ctx = await esbuild.context({
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node20",
  sourcemap: true,
  minify: false,
  logLevel: "info",
  plugins: watch ? [watchLogger] : [],
});

if (watch) {
  await ctx.watch();
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
