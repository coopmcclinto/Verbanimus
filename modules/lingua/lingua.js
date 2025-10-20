import { createRecorder } from "./recorder.js";

// per-category cache key for writes from nested handlers
let currentCategoryKey = null;

// track any running animations so we can cancel between renders
const linguaAnims = new Set();
// keep references to audio contexts to close them on cleanup
const linguaAudioContexts = new Set();
// track any open input streams (mic) to stop them
const linguaStreams = new Set();

export async function init(container) {
  container.innerHTML = `
    <div class="lingua-container">
      <h2>Lingua — Structure / Form</h2>

      <div id="importUI">
        <label class="import-btn">
          📂 Import Word List
          <input type="file" id="importFile" accept=".json" hidden>
        </label>
      </div>

      <nav id="linguaTabs" class="category-tabs"></nav>
      <div id="wordList"></div>
    </div>
  `;

  const APP_VERSION = "1.0";
  const STORAGE_KEY = `linguaData_v${APP_VERSION}`;

  const listContainer = document.getElementById("wordList");
  const importInput = document.getElementById("importFile");
  const tabsContainer = document.getElementById("linguaTabs");
  const status = document.getElementById("status");

  // performance/paging
  let currentPage = 0;
  const ITEMS_PER_PAGE = 12; // tweak if you want bigger/smaller pages

  // mic semaphore
  let isRecording = false;

  // tabs (no alphabetizing; order is whatever is in file)
  const categories = ["nouns", "verbs", "adjectives"];
  let activeCategory = categories[0];

  // --- helper cleanups ---
  function cancelAllAnims() {
    for (const id of linguaAnims) cancelAnimationFrame(id);
    linguaAnims.clear();
  }
  async function closeAllAudioContexts() {
    const closers = [];
    for (const ctx of linguaAudioContexts) {
      closers.push(ctx.close().catch(() => {}));
      linguaAudioContexts.delete(ctx);
    }
    await Promise.allSettled(closers);
  }
  function stopAllStreams() {
    for (const s of linguaStreams) {
      try { s.getTracks().forEach(t => t.stop()); } catch {}
      linguaStreams.delete(s);
    }
  }

  // --- build tab bar ---
  tabsContainer.innerHTML = categories
    .map(cat => `<button data-category="${cat}" class="tab-btn">${cat}</button>`)
    .join("");

  // --- tab switching ---
  tabsContainer.addEventListener("click", e => {
    const btn = e.target.closest("button[data-category]");
    if (!btn) return;
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    activeCategory = btn.dataset.category;
    currentPage = 0; // reset pagination when changing category
    loadCategory(activeCategory);
  });

  // mark default tab
  document.querySelector(`.tab-btn[data-category="${activeCategory}"]`)?.classList.add("active");

  // --- main loader ---
  async function loadCategory(category) {
    // clean previous render’s resources
    cancelAllAnims();
    await closeAllAudioContexts();
    stopAllStreams();

    const CATEGORY_KEY = `${STORAGE_KEY}_${category}`;
    currentCategoryKey = CATEGORY_KEY;
    listContainer.innerHTML = `<p>Loading ${category}...</p>`;

    try {
      let data;
      const saved = localStorage.getItem(CATEGORY_KEY);
      if (saved) {
        data = JSON.parse(saved);
      } else {
        const path = `./modules/lingua/data/${category}.json`;
        data = await (await fetch(path)).json();
      }

      // --- apply decay (only once when reopening) ---
      const lastClosed = parseInt(localStorage.getItem("lingua_lastClosed_v1") || "0");
      const now = Date.now();
      const daysAway = lastClosed ? (now - lastClosed) / (1000 * 60 * 60 * 24) : 0;
      if (daysAway > 0.1) {
        for (const concept of data.concepts) {
          for (const form of Object.values(concept.forms)) {
            const practiced = form.lastPracticed || 0;
            if (practiced < lastClosed && form.familiarity !== undefined) {
              const decayRate = 0.05; // ~5% per day
              form.familiarity *= Math.exp(-decayRate * daysAway);
            }
          }
        }
      }

      // --- ensure required fields exist (self-heal) ---
      for (const concept of data.concepts) {
        for (const [lang, form] of Object.entries(concept.forms)) {
          if (form.familiarity === undefined) form.familiarity = 0.0;
          if (form.lastPracticed === undefined) form.lastPracticed = null;
          if (form.weight === undefined) form.weight = null;
          if (form.voiced === undefined) form.voiced = false;
          if (form.audio === undefined) form.audio = null;
          // optional: derive type from category if absent (keeps future-proof)
          if (form.type === undefined) form.type = category.endsWith("s") ? category.slice(0, -1) : category;
        }
      }

      renderConceptList(data.concepts, data);
      status && (status.textContent = `Loaded ${data.concepts.length} entries.`);

    } catch (err) {
      console.error("Error loading category:", err);
      listContainer.innerHTML = `<p>Failed to load ${category}.</p>`;
    }
  }

  // --- render the word cards + pagination ---
  function renderConceptList(concepts, data) {
    // cancel anims from previous page before re-render
    cancelAllAnims();
    // slice to visible page
    const start = currentPage * ITEMS_PER_PAGE;
    const end = start + ITEMS_PER_PAGE;
    const visible = concepts.slice(start, end);

    // build cards
    const cardsHTML = visible
      .map(concept => {
        const formsHTML = Object.entries(concept.forms)
          .map(([lang, form]) => `
            <div class="form-card ${form.voiced ? "voiced" : "unvoiced"}"
                 data-id="${concept.id}" data-lang="${lang}">
              <strong>${form.word}</strong>
              <span class="lang-tag">${lang}</span>
              <canvas class="waveform" width="200" height="40"></canvas>
              ${
                form.voiced
                  ? `<button class="playBtn" data-src="${form.audio}">▶️</button>
                     <button class="deleteAudioBtn" data-id="${concept.id}" data-lang="${lang}">🗑️</button>`
                  : `<button class="recordBtn" data-id="${concept.id}" data-lang="${lang}">🎙️ Record</button>`
              }
            </div>
          `)
          .join("");

        return `
          <div class="concept-card">
            <div class="concept-meaning">${concept.meaning}</div>
            <div class="concept-forms">${formsHTML}</div>
          </div>
        `;
      })
      .join("");

    // pagination controls
    const totalPages = Math.ceil(concepts.length / ITEMS_PER_PAGE) || 1;
    const pagerHTML = `
      <div class="pagination-controls">
        <button id="prevPage" ${currentPage === 0 ? "disabled" : ""}>⬅️ Prev</button>
        <span>Page ${currentPage + 1} / ${totalPages}</span>
        <button id="nextPage" ${currentPage >= totalPages - 1 ? "disabled" : ""}>Next ➡️</button>
      </div>
    `;

    listContainer.innerHTML = cardsHTML + pagerHTML;

    // single, replaceable event handler to avoid stacking listeners
    listContainer.onclick = async (e) => {
      const recordBtn = e.target.closest(".recordBtn");
      const playBtn = e.target.closest(".playBtn");
      const deleteBtn = e.target.closest(".deleteAudioBtn");
      const prev = e.target.id === "prevPage";
      const next = e.target.id === "nextPage";

      if (prev) {
        if (currentPage > 0) {
          currentPage--;
          window.scrollTo({ top: 0, behavior: "smooth" });
          renderConceptList(concepts, data);
        }
        return;
      }
      if (next) {
        const totalPages2 = Math.ceil(concepts.length / ITEMS_PER_PAGE) || 1;
        if (currentPage < totalPages2 - 1) {
          currentPage++;
          window.scrollTo({ top: 0, behavior: "smooth" });
          renderConceptList(concepts, data);
        }
        return;
      }

      // --- Record ---
      if (recordBtn) {
        if (isRecording) {
          status && (status.textContent = "⚠️ Another recording is in progress.");
          return;
        }
        isRecording = true;

        const id = recordBtn.dataset.id;
        const lang = recordBtn.dataset.lang;
        const concept = data.concepts.find(c => c.id === id);
        const form = concept?.forms?.[lang];
        if (!concept || !form) { isRecording = false; return; }

        const canvas = recordBtn.closest(".form-card").querySelector(".waveform");
        const ctx = canvas.getContext("2d");
        canvas.classList.add("active");

        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        linguaStreams.add(stream);

        const audioCtx = new AudioContext();
        linguaAudioContexts.add(audioCtx);

        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 2048;
        const bufferLength = analyser.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLength);
        source.connect(analyser);

        let animId;
        function drawWave() {
          animId = requestAnimationFrame(drawWave);
          linguaAnims.add(animId);
          analyser.getByteTimeDomainData(dataArray);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.beginPath();
          const sliceWidth = canvas.width / bufferLength;
          let x = 0;
          for (let i = 0; i < bufferLength; i++) {
            const v = dataArray[i] / 128.0;
            const y = (v * canvas.height) / 2;
            i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
            x += sliceWidth;
          }
          ctx.strokeStyle = "#aef0ff";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        drawWave();

        const recorder = await createRecorder();
        status && (status.textContent = `Recording ${form.word} (${lang})...`);
        recordBtn.textContent = "⏹️ Stop";
        recorder.start();

        recordBtn.onclick = async () => {
          const audioUrl = await recorder.stop();

          // cleanup visuals + audio graph
          try { cancelAnimationFrame(animId); linguaAnims.delete(animId); } catch {}
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          canvas.classList.remove("active");
          try { await audioCtx.close(); linguaAudioContexts.delete(audioCtx); } catch {}
          try { stream.getTracks().forEach(t => t.stop()); linguaStreams.delete(stream); } catch {}
          isRecording = false;

          form.audio = audioUrl;
          form.voiced = true;
          form.lastPracticed = Date.now();
          form.familiarity = Math.min((form.familiarity || 0) + 0.1, 1.0);
          status && (status.textContent = `Saved voice for ${form.word} (${lang})`);

          // swap controls
          recordBtn.outerHTML = `
            <button class="playBtn" data-src="${form.audio}">▶️</button>
            <button class="deleteAudioBtn" data-id="${id}" data-lang="${lang}">🗑️</button>
          `;

          localStorage.setItem(currentCategoryKey, JSON.stringify(data));
        };
        return;
      }

      // --- Play ---
      if (playBtn) {
        const audio = new Audio(playBtn.dataset.src);
        const card = playBtn.closest(".form-card");
        const canvas = card.querySelector(".waveform");
        const ctx = canvas.getContext("2d");
        canvas.classList.add("active");

        const audioCtx = new AudioContext();
        linguaAudioContexts.add(audioCtx);

        const src = audioCtx.createMediaElementSource(audio);
        const analyser = audioCtx.createAnalyser();
        src.connect(analyser);
        analyser.connect(audioCtx.destination);

        const bufferLength = analyser.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLength);

        let anim;
        function drawPlayWave() {
          anim = requestAnimationFrame(drawPlayWave);
          linguaAnims.add(anim);
          analyser.getByteTimeDomainData(dataArray);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.beginPath();
          const sliceWidth = canvas.width / bufferLength;
          let x = 0;
          for (let i = 0; i < bufferLength; i++) {
            const v = dataArray[i] / 128.0;
            const y = (v * canvas.height) / 2;
            i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
            x += sliceWidth;
          }
          ctx.strokeStyle = "#aef0ff";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        drawPlayWave();

        audio.play();
        audio.addEventListener("ended", async () => {
          try { cancelAnimationFrame(anim); linguaAnims.delete(anim); } catch {}
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          canvas.classList.remove("active");
          try { await audioCtx.close(); linguaAudioContexts.delete(audioCtx); } catch {}
        });

        // familiarity bump on play
        const id = card.dataset.id;
        const lang = card.dataset.lang;
        const concept = data.concepts.find(c => c.id === id);
        const form = concept.forms[lang];
        form.lastPracticed = Date.now();
        form.familiarity = Math.min((form.familiarity || 0) + 0.05, 1.0);
        localStorage.setItem(currentCategoryKey, JSON.stringify(data));

        return;
      }

      // --- Delete ---
      if (deleteBtn) {
        const id = deleteBtn.dataset.id;
        const lang = deleteBtn.dataset.lang;
        const concept = data.concepts.find(c => c.id === id);
        const form = concept?.forms?.[lang];
        if (form) {
          // revoke blob URL if present to free memory
          try {
            if (form.audio && typeof form.audio === "string" && form.audio.startsWith("blob:")) {
              URL.revokeObjectURL(form.audio);
            }
          } catch {}
          form.audio = null;
          form.voiced = false;

          localStorage.setItem(currentCategoryKey, JSON.stringify(data));

          // re-render just the current page (keeps pagination state)
          renderConceptList(concepts, data);
          status && (status.textContent = `Deleted audio for ${form.word} (${lang})`);
        }
        return;
      }
    };
  }

  // --- Import feature (kept simple; optional) ---
  importInput?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const newWords = JSON.parse(text);

    // load existing category (from cache or fresh)
    let data;
    const saved = localStorage.getItem(currentCategoryKey);
    if (saved) data = JSON.parse(saved);
    else {
      const cat = activeCategory;
      const path = `./modules/lingua/data/${cat}.json`;
      data = await (await fetch(path)).json();
    }

    // simple append if not duplicate (by english word as example)
    let added = 0;
    let nextId = (data.concepts?.length || 0) + 1;
    for (const word of newWords) {
      const exists = data.concepts.some(c => {
        const eng = c.forms?.english?.word?.toLowerCase?.();
        return eng && eng === (word.word || word.english)?.toLowerCase?.();
      });
      if (exists) continue;

      data.concepts.push({
        id: String(nextId).padStart(4, "0"),
        meaning: word.translation || word.meaning || word.word || "—",
        forms: {
          english: { word: word.word || word.english || "—", audio: null, voiced: false, familiarity: 0, lastPracticed: null, weight: null }
        }
      });
      nextId++; added++;
    }

    localStorage.setItem(currentCategoryKey, JSON.stringify(data));
    // reset to first page so new items are obvious
    currentPage = 0;
    renderConceptList(data.concepts, data);
    status && (status.textContent = `✅ Imported ${added} new words`);
    e.target.value = "";
  });

  // --- record close time (for decay-on-reopen) ---
  window.addEventListener("beforeunload", () => {
    localStorage.setItem("lingua_lastClosed_v1", Date.now().toString());
    // best-effort resource cleanup
    cancelAllAnims();
    stopAllStreams();
    // allow contexts to close asynchronously
    for (const ctx of linguaAudioContexts) { try { ctx.close(); } catch {} }
    linguaAudioContexts.clear();
  });

  // --- initial load ---
  loadCategory(activeCategory);
}
