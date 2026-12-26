/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#0F0F0F",
        surface: "#181818",
        surfaceHover: "#202020",
        border: "#2A2A2A",
        textMain: "#F5F5F5",
        textMuted: "#8A8A8A",
      },
    },
  },
  plugins: [],
};
