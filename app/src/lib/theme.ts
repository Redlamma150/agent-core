/** The look the owner picked on this device (dark by default, like Paperclip). */
export const themeStore = {
  get: (): "dark" | "light" => (localStorage.getItem("theme") === "light" ? "light" : "dark"),
  set(theme: "dark" | "light") {
    localStorage.setItem("theme", theme);
    applyTheme();
  },
};
export function applyTheme() {
  const light = themeStore.get() === "light";
  document.documentElement.dataset.theme = light ? "light" : "dark";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#F6F5F1" : "#141413");
}
