import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", ".wrangler/**"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    languageOptions: {
      globals: {
        WebSocket: "readonly",
        WebSocketPair: "readonly",
        WebSocketRequestResponsePair: "readonly",
        DurableObject: "readonly"
      }
    }
  }
);
