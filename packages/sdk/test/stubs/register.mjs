// Tests only: resolve "react-native" to the stub beside this file, since this
// repository doesn't install React Native.
import { register } from "node:module";
register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === "react-native") return { url: ${JSON.stringify(new URL("./react-native.js", import.meta.url).href)}, shortCircuit: true };
    return next(specifier, context);
  }`));
