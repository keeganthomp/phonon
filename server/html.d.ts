// esbuild inlines the built studio as text.
declare module "*.html" {
  const text: string;
  export default text;
}
