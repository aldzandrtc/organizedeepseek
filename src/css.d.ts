// Allow importing .css files as text strings (esbuild `text` loader).
// Used by the content/sidebar-inject.ts and options/main.ts to inject the
// organizer stylesheet into a shadow root.
declare module '*.css' {
  const content: string;
  export default content;
}
