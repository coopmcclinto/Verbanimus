export async function importWordList(url) {
  const res = await fetch(url);
  const newWords = await res.json();
  const linguaRes = await fetch('./modules/lingua/lingua.json');
  const linguaData = await linguaRes.json();

  let nextId = linguaData.entries ? linguaData.entries.length + 1 : linguaData.concepts.length + 1;
  const entries = linguaData.entries || linguaData.concepts.flatMap(c => Object.values(c.forms));

  for (const word of newWords) {
    if (!entries.some(e => e.word === word.word)) {
      entries.push({
        id: nextId.toString().padStart(4, "0"),
        word: word.word,
        translation: word.translation || "",
        type: word.type || "",
        gender: word.gender || "",
        example: word.example || [],
        audio: null,
        voiced: false
      });
      nextId++;
    }
  }

  localStorage.setItem('linguaData', JSON.stringify(linguaData));
  return linguaData;
}
