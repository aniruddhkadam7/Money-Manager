import type { MetadataRoute } from "next";

/** Lets "Add to Home Screen" open the app full screen, without the browser's address and tab bars. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Money Manager",
    short_name: "Money",
    description: "A simple personal expense tracker.",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    // The header's logo: a white wallet on the app's green. Android crops the maskable one to its own shape.
    icons: [
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
      { src: "/icon.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
