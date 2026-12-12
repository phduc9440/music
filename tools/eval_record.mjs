/**
 * Đo độ chính xác của trang Ghi từ đàn MIDI trên bản ghi thật (D-08).
 *
 *   cd music-web && npm run eval:record
 *   npm run eval:record -- --quantizer /đường/dẫn/recording.ts   (so với một phiên bản lượng tử khác)
 *
 * Dữ liệu ở tools/record-eval: answers/<bài>.musicxml là đáp án, recordings/<bài>__<người>.json (hoặc .mid) là file tải
 * từ nút "Tải bản ghi thô". In F1 (%) theo phách + cao độ, thêm đúng khuông, thêm đúng trường độ.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ScoreDocument } from "../music-web/src/components/editor/core/ScoreDocument.ts";
import { readRawRecording } from "../music-web/src/components/scores/record/rawRecording.ts";
import { pickupSkip } from "../music-web/src/components/scores/record/recording.ts";
import {
  collectTakes,
  takesEnd,
} from "../music-web/src/components/scores/record/takes.ts";
import {
  addScore,
  emptyScore,
  notesOfTracks,
  percentages,
} from "../music-web/tests/record/support/metrics.mjs";

const root = fileURLToPath(new URL("./record-eval/", import.meta.url));
const flag = process.argv.indexOf("--quantizer");
const quantizerPath =
  flag > 0
    ? resolve(process.argv[flag + 1])
    : fileURLToPath(
        new URL(
          "../music-web/src/components/scores/record/recording.ts",
          import.meta.url,
        ),
      );
const { quantize } = await import(pathToFileURL(quantizerPath).href);

/** Nốt của đáp án theo đơn vị 1/24 nốt đen, đọc thẳng từ MusicXML; nốt nối dấu luyến tính là một, bỏ nốt hoa mỹ. */
function answerNotes(file) {
  const doc = ScoreDocument.parse(readFileSync(file, "utf8"));
  const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const notes = [];
  const tied = new Map();
  let divisions = 1;
  let measureStart = 0;
  for (const measure of doc.getMeasures(0)) {
    let at = measureStart;
    let chordAt = at;
    let end = at;
    for (const el of Array.from(measure.children)) {
      const text = (tag) =>
        el.getElementsByTagName(tag)[0]?.textContent?.trim();
      if (el.tagName === "attributes")
        divisions = Number(text("divisions") ?? divisions);
      const length = (Number(text("duration") ?? 0) * 24) / divisions;
      if (el.tagName === "backup") at -= length;
      else if (el.tagName === "forward") at += length;
      else if (
        el.tagName === "note" &&
        el.getElementsByTagName("grace").length === 0
      ) {
        const chord = el.getElementsByTagName("chord").length > 0;
        if (!chord) {
          chordAt = at;
          at += length;
        }
        if (text("step")) {
          const midi =
            12 * (Number(text("octave")) + 1) +
            STEPS[text("step")] +
            Number(text("alter") ?? 0);
          const staff = Number(text("staff") ?? 1) - 1;
          const ties = Array.from(el.getElementsByTagName("tie")).map((t) =>
            t.getAttribute("type"),
          );
          const key = `${staff}:${midi}`;
          let note = ties.includes("stop") ? tied.get(key) : undefined;
          if (note) note.length += length;
          else notes.push((note = { midi, start: chordAt, length, staff }));
          if (ties.includes("start")) tied.set(key, note);
          else tied.delete(key);
        }
      }
      end = Math.max(end, at);
    }
    measureStart = end;
  }
  return notes.map((n) => ({
    ...n,
    start: Math.round(n.start),
    length: Math.round(n.length),
  }));
}

function recordedNotes({ settings, grid, takes }, useLatency) {
  // Đáp án chia tay ở Đô giữa
  const full = { ...settings, splitMidi: 60 };
  const all = collectTakes(
    useLatency ? takes : takes.map((t) => ({ ...t, latencyMs: 0 })),
    full,
  );
  const tracks = quantize(all.notes, full, grid, takesEnd(all), all.pedal);
  const skip = pickupSkip(tracks, full);
  return notesOfTracks(tracks).map((n) => ({ ...n, start: n.start - skip }));
}

const files = readdirSync(`${root}recordings`)
  .filter((f) => /\.(json|midi?)$/i.test(f))
  .sort();
if (files.length === 0) {
  console.log(
    "Chưa có bản ghi nào trong tools/record-eval/recordings (xem README.md ở đó).",
  );
  process.exit(0);
}

const groups = new Map();
const print = (label, score) => {
  const p = percentages(score);
  console.log(
    `| ${label} | ${p.onset.toFixed(1)} | ${p.staff.toFixed(1)} | ${p.length.toFixed(1)} |`,
  );
};
console.log(
  "| Bản ghi | Đúng phách + cao độ | + đúng khuông | + đúng trường độ |\n|---|---|---|---|",
);
for (const file of files) {
  const [piece, player = "?"] = file.replace(/\.[^.]+$/, "").split("__");
  const answerFile = `${root}answers/${piece}.musicxml`;
  if (!existsSync(answerFile)) {
    console.error(`Bỏ qua ${file}: không có đáp án ${piece}.musicxml`);
    process.exitCode = 1;
    continue;
  }
  const expected = answerNotes(answerFile);
  const raw = readRawRecording(
    new Uint8Array(readFileSync(`${root}recordings/${file}`)),
  );
  print(
    `${piece} (${player})`,
    addScore(emptyScore(), expected, recordedNotes(raw, true)),
  );
  for (const [group, useLatency] of [
    [player, true],
    ["tất cả", true],
    ["tất cả, không bù độ trễ", false],
  ]) {
    if (!groups.has(group)) groups.set(group, emptyScore());
    addScore(groups.get(group), expected, recordedNotes(raw, useLatency));
  }
}
for (const [group, score] of groups) print(`**${group}**`, score);
