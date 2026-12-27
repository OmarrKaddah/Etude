// The coach. It never judges your playing itself: the measurements come from the follower,
// and a language model only puts them into words and answers questions. Three voices, in
// order: a model on your own computer (Ollama, through the local engine), Claude (when the
// app runs inside claude.ai), or plain rules, which always work.
import { engine, chat as localChat } from './local.js';
import { measureLabel } from './feedback.js';
import { keyName } from './music.js';

let sample; const claude = async () => (sample === undefined ? (sample = globalThis.claude?.use ? await Promise.race([globalThis.claude.use('sample').catch(() => null), new Promise((r) => setTimeout(() => r(null), 15000))]) : null) : sample);
export async function coachVoice() { if (engine.info?.llm?.models?.length) return { id: 'local', name: `${engine.info.llm.model} on this computer` }; if (await claude()) return { id: 'claude', name: 'Claude' }; return { id: 'rules', name: null }; }

export function takeFacts(score, sum, { mode, hands, tempo, input }) {
  return {
    piece: score.title, composer: score.composer, key: score.meta?.maqam ? `maqam ${score.meta.maqam.id}` : keyName(score.fifths, score.mode), written_tempo: Math.round(score.tempo), played_tempo: mode === 'timed' ? Math.round(tempo) : 'free', mode: { wait: 'the app waits for each note, so timing was not judged', timed: 'with a beat', free: 'own tempo' }[mode], hands: { R: 'right hand only', L: 'left hand only', both: 'both hands' }[hands], heard_through: input,
    notes_right: `${sum.hits} of ${sum.total}`, extra_notes: sum.wrong, bars_played: sum.measures.filter((m) => m.total).map((m) => ({ bar: measureLabel(score, m.measure), score: Math.round(m.grade * 100) })).slice(0, 48),
    average_timing_ms: mode === 'wait' ? null : { right_hand: sum.hand.R.meanDevMs && Math.round(sum.hand.R.meanDevMs), left_hand: sum.hand.L.meanDevMs && Math.round(sum.hand.L.meanDevMs), note: 'negative = early' }, problems: sum.issues.map((i) => i.text),
  };
}
const SYS = `You are a warm, exact piano teacher speaking to one adult student about the take they just played.
Rules: Use only the measurements given; never invent something you did not measure (you cannot see hands or hear tone). Name bars only by the numbers in the data. Say one true good thing, then the single most useful fix and exactly how to practise it (which bars, which hand, what tempo, how many times), then what to do next. If the notes were nearly all right, talk about tempo or musical shape instead. The listening software can be wrong; if one odd error stands out, allow for that. Under 110 words, plain sentences, no headings, no lists, no emoji.`;

async function speak(messages, onText, signal) {
  const v = await coachVoice();
  if (v.id === 'local') return { text: await localChat(messages, { onText, signal }), by: v.name };
  if (v.id === 'claude') { const [s, ...rest] = messages, m = rest.map((x) => ({ ...x })); m[0].content = s.content + '\n\n' + m[0].content; const r = await (await claude())(m, { onText: ({ text }) => onText?.(text), signal, cache: false }); return { text: r.text, by: v.name }; }
  return null;
}
// A bar number the student never played means the model is making things up.
function grounded(text, facts) { const ok = new Set(facts.bars_played.map((b) => b.bar)); return [...text.matchAll(/\bbars?\s+(\d+)(?:\s*(?:[-–]|to|and)\s*(\d+))?/gi)].every((m) => ok.has(+m[1]) && (!m[2] || ok.has(+m[2]))); }

export function ruleAdvice(f, sum) {
  const good = sum.accuracy > 0.95 ? 'The notes are there.' : sum.accuracy > 0.8 ? 'Most of it is already in your hands.' : 'A first pass is for finding out where the hard places are, and now you know.', worst = [...f.bars_played].sort((a, b) => a.score - b.score)[0];
  if (sum.accuracy > 0.95 && !sum.wrong) { const t = f.average_timing_ms; const l = t && Math.abs(t.right_hand ?? 0) > 50 ? ` Your right hand runs ${t.right_hand < 0 ? 'ahead of' : 'behind'} the beat by about ${Math.abs(t.right_hand)} ms; play once more listening only to the click.` : f.played_tempo === 'free' ? ' Next, switch to Keep time at a comfortable tempo and see whether the rhythm holds.' : f.played_tempo < f.written_tempo ? ` Move the tempo up by five and keep it this clean until you reach ${f.written_tempo}.` : ' You are at full tempo. Turn the help off and play from the page.'; return good + l; }
  return `${good} Bar ${worst.bar} needs you most (${worst.score}%). Play it alone, hands separately, three times in a row without a slip, then add the bar before it so you learn the way in. Then the whole passage once, slowly.`;
}
export async function explainTake(facts, sum, onText, signal) {
  const rules = { text: ruleAdvice(facts, sum), by: null };
  try { const r = await speak([{ role: 'system', content: SYS }, { role: 'user', content: 'Measurements:\n' + JSON.stringify(facts) }], onText, signal); if (!r?.text) return rules; return grounded(r.text, facts) ? r : { ...rules, note: 'The model named a bar you did not play, so this is the plain reading of the numbers.' }; }
  catch (e) { if (e?.name === 'AbortError') throw e; return { ...rules, note: e?.code === 'rate_limited' ? 'The model is busy.' : undefined }; }
}
export async function ask(question, facts, history, onText, signal) {
  const r = await speak([{ role: 'system', content: SYS.replace('Under 110 words', 'Now answer the student’s question. Musical questions of any kind are welcome, including maqam and theory. Say so if you are unsure. Under 130 words') }, { role: 'user', content: 'Measurements of the last take:\n' + JSON.stringify(facts) }, { role: 'assistant', content: 'I have them.' }, ...history, { role: 'user', content: question }], onText, signal);
  return r ?? { text: 'Questions need a language model. Run Étude on your computer with Ollama, or open it inside Claude. The numbers above do not need one.', by: null };
}
