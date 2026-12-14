// Single source of truth lives in the publishable package; this entry only lets
// pi's extensions/*/index.ts discovery load it.
export { default } from "../../packages/pi-model-thinking-selector/extensions/model-thinking-selector";
