import * as Lingua from "./modules/lingua/lingua.js";

Lingua.init(document.getElementById("content"));


document.addEventListener("DOMContentLoaded", () => {
  const buttons = document.querySelectorAll("nav button");
  const content = document.getElementById("content");

  buttons.forEach(button => {
    button.addEventListener("click", () => loadModule(button.dataset.module));
  });

  async function loadModule(name) {
    content.innerHTML = `<p>Loading ${name}...</p>`;
    try {
      const module = await import(`./modules/${name}/${name}.js`);
      content.innerHTML = "";
      module.init(content);
    } catch (err) {
      content.innerHTML = `<p>Module ${name} not found.</p>`;
      console.error(err);
    }
  }

  // Load Lingua by default
  loadModule("lingua");
});
