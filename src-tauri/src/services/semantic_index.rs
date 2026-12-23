//! Per-project semantic index over memories and skills.
//!
//! Deliberately NOT a vector database: the corpus is hundreds of items, so an
//! exact brute-force cosine over a JSON-persisted matrix beats any ANN setup —
//! zero services, zero extra deps, exact results. If a corpus ever grows past
//! ~50k items this file's API stays and the backend swaps.
//!
//! Incremental: entries are keyed by source id and content hash — reindex only
//! embeds new/changed texts and drops removed sources. A scheme bump (model
//! change) invalidates everything at once.

use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::services::context_service::memory_dir_for;
use crate::services::embedding_service::{cosine, Embedder, EMBEDDING_SCHEME};
use crate::services::project_index;
use crate::services::{memory_service, skills_service};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexEntry {
    /// Stable source id, e.g. "memory:distribution-channels.md" or
    /// "skill:project:release-flow".
    pub id: String,
    /// "memory" | "skill"
    pub kind: String,
    pub title: String,
    /// Short plain-text preview for result lists (never the full content).
    pub snippet: String,
    /// Hash of the source text — the incremental-reindex currency.
    pub content_hash: u64,
    /// The document as a whole (its head): what "is this note about the same
    /// thing as that one" compares.
    pub vector: Vec<f32>,
    /// The document cut into passages, each with its own vector: what a
    /// prompt is matched against, so an answer in the fourth section of a
    /// long note is found and is the part handed over.
    #[serde(default)]
    pub passages: Vec<Passage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub text: String,
    pub vector: Vec<f32>,
}

/// Shape of the stored file. 2 added passages and the background vectors; an
/// older file is rebuilt.
const INDEX_FORMAT: u32 = 2;

/// Sentences about nothing in particular, embedded once per index: what a
/// prompt looks like to the model when it is not about any note. e5 scores
/// everything high (an "ok" and an unrelated note sit near 0.8), and how high
/// depends on the prompt's language and length, so no fixed cosine separates
/// "about this note" from "a sentence like any other". The prompt's own
/// similarity to these is the level a note has to rise above
/// (`PromptHit::lift`). English and Spanish, chat and work, on purpose.
const BACKGROUND: &[&str] = &[
    "ok",
    "yes, go ahead",
    "sí, dale",
    "thanks",
    "continue with the next step",
    "fix the bug",
    "arreglá el error",
    "run the tests",
    "corré las pruebas",
    "explain this code",
    "explicame este código",
    "write a function that sorts a list",
    "what does this error mean",
    "refactor this file",
    "add a comment",
    "the weather is nice today",
    "hoy llueve en la ciudad",
    "the meeting is at three",
    "I had coffee this morning",
    "update the documentation",
    "create a new branch",
    "why is it slow",
    "por qué anda lento",
    "show me the diff",
];

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndexFile {
    /// Embedding scheme these vectors belong to; mismatch = full re-embed.
    #[serde(default)]
    scheme: String,
    #[serde(default)]
    format: u32,
    /// `BACKGROUND`, embedded with this scheme.
    #[serde(default)]
    background: Vec<Vec<f32>>,
    #[serde(default)]
    entries: Vec<IndexEntry>,
}

impl IndexFile {
    fn current(&self) -> bool {
        self.scheme == EMBEDDING_SCHEME
            && self.format == INDEX_FORMAT
            && self.background.len() == BACKGROUND.len()
    }
}

/// A search hit as the injection path needs it: with the evidence that the
/// note is about this prompt, which a bare cosine is not.
#[derive(Debug, Clone)]
pub struct PromptHit {
    pub hit: SearchHit,
    /// The note's score minus the prompt's highest score against the
    /// background sentences. Around zero or below: the note is no closer to
    /// the prompt than a sentence about nothing.
    pub lift: f32,
    /// Share of the prompt's words found in the note, each word weighted by
    /// how few notes have it: an exact name or an error code counts for a
    /// lot, "file" for little. 0 when they share nothing.
    pub coverage: f32,
    /// What the hits are ordered by: lift, plus a little for coverage.
    pub rank: f32,
}

/// How much full coverage adds to the rank. Measured: enough to put the note
/// that names the thing above a neighbour that only sounds like it, small
/// enough that meaning still decides.
const COVERAGE_WEIGHT: f32 = 0.03;

/// The words of a text that can tell one note from another: lowercased runs
/// of letters and digits, three characters or more.
fn words(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 3)
        .map(str::to_lowercase)
}

/// An index file as search uses it: parsed, with each entry's words.
struct Loaded {
    file: IndexFile,
    words: Vec<HashSet<String>>,
}

impl Loaded {
    fn of(file: IndexFile) -> Self {
        let words = file
            .entries
            .iter()
            .map(|e| {
                let mut set: HashSet<String> = words(&e.title).collect();
                for p in &e.passages {
                    set.extend(words(&p.text));
                }
                set
            })
            .collect();
        Self { file, words }
    }
}

/// One indexable source document, gathered by the caller.
#[derive(Debug, Clone)]
pub struct SourceDoc {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub snippet: String,
    pub score: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReindexReport {
    pub indexed: usize,
    pub reused: usize,
    pub removed: usize,
    pub total: usize,
}

fn hash_text(text: &str) -> u64 {
    let mut h = DefaultHasher::new();
    text.hash(&mut h);
    h.finish()
}

fn snippet_of(text: &str) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut cut: String = clean.chars().take(180).collect();
    if clean.chars().count() > 180 {
        cut.push('…');
    }
    cut
}

fn index_dir() -> AppResult<PathBuf> {
    let dir = dirs::data_local_dir()
        .ok_or_else(|| AppError::Other("cannot resolve data dir".into()))?
        .join("agent-console")
        .join("semantic-index");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn index_path(project_root: &str) -> AppResult<PathBuf> {
    Ok(index_dir()?.join(format!("{}.json", project_index::file_key(project_root))))
}

fn load(path: &Path) -> IndexFile {
    let Ok(raw) = fs::read_to_string(path) else {
        return IndexFile::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

/// Parsed index files, kept while the file on disk is the one that was read
/// (same modification time and size). Search runs on every prompt, and with
/// a vector per passage the file is megabytes of JSON: parsing it once per
/// change instead of once per prompt is the difference.
const CACHE_SLOTS: usize = 4;
type CacheKey = (PathBuf, std::time::SystemTime, u64);
static CACHE: std::sync::Mutex<Vec<(CacheKey, std::sync::Arc<Loaded>)>> =
    std::sync::Mutex::new(Vec::new());

fn load_cached(path: &Path) -> std::sync::Arc<Loaded> {
    let Some(key) = fs::metadata(path)
        .ok()
        .and_then(|m| Some((path.to_path_buf(), m.modified().ok()?, m.len())))
    else {
        return std::sync::Arc::new(Loaded::of(load(path)));
    };
    let mut cache = CACHE.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(pos) = cache.iter().position(|(k, _)| *k == key) {
        let hit = cache.remove(pos);
        let file = hit.1.clone();
        cache.push(hit);
        return file;
    }
    let file = std::sync::Arc::new(Loaded::of(load(path)));
    cache.retain(|(k, _)| k.0 != key.0);
    if cache.len() >= CACHE_SLOTS {
        cache.remove(0);
    }
    cache.push((key, file.clone()));
    file
}

// ---------------------------------------------------------------------------
// Passages.
// ---------------------------------------------------------------------------

/// A passage is about a paragraph or a short section: small enough to hand to
/// an agent whole, large enough to mean something alone.
const PASSAGE_MAX_CHARS: usize = 600;
/// Below this a piece (a lone heading, a one-line paragraph) joins the next.
const PASSAGE_MIN_CHARS: usize = 120;
/// Passages kept per document: enough for everything `MAX_SOURCE_CHARS`
/// lets in, so the last section of a long note is as findable as the first.
const MAX_PASSAGES: usize = 24;
/// How much of a matched passage a search hit carries.
const PASSAGE_SNIPPET_CHARS: usize = 420;

fn char_len(s: &str) -> usize {
    s.chars().count()
}

/// The text after a leading `---` front matter block, or all of it.
fn strip_frontmatter(text: &str) -> &str {
    let Some(after) = text.strip_prefix("---") else {
        return text;
    };
    match after.find("\n---") {
        Some(end) => {
            let rest = &after[end + 4..];
            rest.find('\n').map(|nl| &rest[nl + 1..]).unwrap_or("")
        }
        None => text,
    }
}

/// Cut a block longer than a passage at word boundaries.
fn wrap_block(block: &str) -> Vec<String> {
    if char_len(block) <= PASSAGE_MAX_CHARS {
        return vec![block.to_string()];
    }
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut cur_len = 0usize;
    for word in block.split_inclusive(char::is_whitespace) {
        let n = char_len(word);
        if cur_len > 0 && cur_len + n > PASSAGE_MAX_CHARS {
            out.push(std::mem::take(&mut cur).trim_end().to_string());
            cur_len = 0;
        }
        // A single unbroken run longer than a passage is cut by characters.
        if n > PASSAGE_MAX_CHARS {
            let chars: Vec<char> = word.chars().collect();
            for piece in chars.chunks(PASSAGE_MAX_CHARS) {
                out.push(piece.iter().collect::<String>().trim_end().to_string());
            }
            continue;
        }
        cur.push_str(word);
        cur_len += n;
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim_end().to_string());
    }
    out.retain(|p| !p.is_empty());
    out
}

/// Cut a markdown document into passages: front matter dropped, a heading
/// opens a passage and stays with the text under it, paragraphs are packed
/// together up to the passage size, a fenced code block is never cut at its
/// blank lines or `#` comments.
fn split_passages(text: &str) -> Vec<String> {
    // (opens with a heading, text)
    let mut blocks: Vec<(bool, String)> = Vec::new();
    let mut cur = String::new();
    let mut cur_heading = false;
    let mut fenced = false;
    let mut flush = |cur: &mut String, cur_heading: &mut bool| {
        if !cur.trim().is_empty() {
            blocks.push((*cur_heading, cur.trim_end().to_string()));
        }
        cur.clear();
        *cur_heading = false;
    };
    for line in strip_frontmatter(text).lines() {
        let trimmed = line.trim();
        let fence = trimmed.starts_with("```") || trimmed.starts_with("~~~");
        if !fenced && !fence {
            let heading = trimmed.starts_with('#');
            if trimmed.is_empty() || heading {
                flush(&mut cur, &mut cur_heading);
            }
            if trimmed.is_empty() {
                continue;
            }
            if heading {
                cur_heading = true;
            }
        }
        if fence {
            fenced = !fenced;
        }
        if !cur.is_empty() {
            cur.push('\n');
        }
        cur.push_str(line.trim_end());
    }
    flush(&mut cur, &mut cur_heading);

    let mut out: Vec<String> = Vec::new();
    for (heading, block) in blocks {
        for (i, piece) in wrap_block(&block).into_iter().enumerate() {
            let opens = heading && i == 0;
            match out.last_mut() {
                Some(last)
                    if (!opens || char_len(last) < PASSAGE_MIN_CHARS)
                        && char_len(last) + char_len(&piece) < PASSAGE_MAX_CHARS =>
                {
                    last.push('\n');
                    last.push_str(&piece);
                }
                _ => out.push(piece),
            }
        }
    }
    out.truncate(MAX_PASSAGES);
    out
}

/// What is embedded for a passage: the document's title gives a paragraph
/// lifted out of its note the subject it lost.
fn passage_input(title: &str, passage: &str) -> String {
    format!("{title}\n{passage}")
}

fn passage_snippet(text: &str) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut cut: String = clean.chars().take(PASSAGE_SNIPPET_CHARS).collect();
    if char_len(&clean) > PASSAGE_SNIPPET_CHARS {
        cut.push('…');
    }
    cut
}

fn save(path: &Path, file: &IndexFile) -> AppResult<()> {
    let raw = serde_json::to_string(file).map_err(|e| AppError::Other(e.to_string()))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, raw)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

static REINDEX: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Reconcile the index with `sources`: embed new/changed docs, keep unchanged
/// vectors, drop entries whose source disappeared. The embedder is only called
/// for texts that actually need it.
pub fn reindex(
    project_root: &str,
    sources: &[SourceDoc],
    embedder: &mut dyn Embedder,
) -> AppResult<ReindexReport> {
    // One pass at a time: the passes share the index file and its temp name,
    // and the prompt path now starts its own beside the Coach's.
    let _one = REINDEX.lock().unwrap_or_else(|p| p.into_inner());
    let path = index_path(project_root)?;
    let mut existing = load(&path);
    if !existing.current() {
        existing.entries.clear();
        existing.background.clear();
    }
    let mut background = std::mem::take(&mut existing.background);
    let old: HashMap<String, IndexEntry> = existing
        .entries
        .into_iter()
        .map(|e| (e.id.clone(), e))
        .collect();

    let mut entries: Vec<IndexEntry> = Vec::with_capacity(sources.len());
    let mut to_embed: Vec<(usize, &SourceDoc, u64)> = Vec::new();
    let mut reused = 0usize;

    for doc in sources {
        let h = hash_text(&doc.text);
        match old.get(&doc.id) {
            Some(prev) if prev.content_hash == h => {
                reused += 1;
                entries.push(IndexEntry {
                    title: doc.title.clone(),
                    snippet: snippet_of(&doc.text),
                    ..prev.clone()
                });
            }
            _ => {
                // Placeholder keeps source order; vector filled below.
                entries.push(IndexEntry {
                    id: doc.id.clone(),
                    kind: doc.kind.clone(),
                    title: doc.title.clone(),
                    snippet: snippet_of(&doc.text),
                    content_hash: h,
                    vector: Vec::new(),
                    passages: Vec::new(),
                });
                to_embed.push((entries.len() - 1, doc, h));
            }
        }
    }

    if !to_embed.is_empty() || background.is_empty() {
        // One batch: per document its head, then each of its passages; the
        // background sentences last, when the file does not have them yet.
        let cut: Vec<Vec<String>> = to_embed
            .iter()
            .map(|(_, d, _)| split_passages(&d.text))
            .collect();
        let mut texts: Vec<String> = Vec::new();
        // A note that is one passage is not embedded twice: its own vector
        // already is that passage's. Most notes are this short, and it
        // halves the first build.
        for ((_, d, _), passages) in to_embed.iter().zip(&cut) {
            texts.push(clip(&d.text));
            if passages.len() > 1 {
                texts.extend(passages.iter().map(|p| passage_input(&d.title, p)));
            }
        }
        let fresh_background = background.is_empty();
        if fresh_background {
            texts.extend(BACKGROUND.iter().map(|s| s.to_string()));
        }
        let mut vectors = embedder.embed_passages(&texts)?.into_iter();
        if vectors.len() != texts.len() {
            return Err(AppError::Other(
                "embedder returned a mismatched vector count".into(),
            ));
        }
        for ((idx, _, _), passages) in to_embed.iter().zip(cut) {
            let whole = vectors.next().unwrap_or_default();
            let alone = passages.len() == 1;
            entries[*idx].passages = passages
                .into_iter()
                .map(|text| Passage {
                    text,
                    vector: if alone {
                        whole.clone()
                    } else {
                        vectors.next().unwrap_or_default()
                    },
                })
                .collect();
            entries[*idx].vector = whole;
        }
        if fresh_background {
            background = vectors.collect();
        }
    }

    let indexed = to_embed.len();
    let removed = old.len().saturating_sub(reused);
    let total = entries.len();
    save(
        &path,
        &IndexFile {
            scheme: EMBEDDING_SCHEME.to_string(),
            format: INDEX_FORMAT,
            background,
            entries,
        },
    )?;
    Ok(ReindexReport {
        indexed,
        reused,
        removed,
        total,
    })
}

/// Top-k cosine search over the stored index. Returns an empty list (not an
/// error) when no index exists yet.
///
/// A document scores as its best part: the highest of its own vector and its
/// passages'. The hit's snippet is the passage that matched best — the part
/// worth reading, not the note's first lines. An index written before
/// passages still answers, by document, until it is rebuilt.
pub fn search(
    project_root: &str,
    query: &str,
    k: usize,
    embedder: &mut dyn Embedder,
) -> AppResult<Vec<SearchHit>> {
    let path = index_path(project_root)?;
    let loaded = load_cached(&path);
    let file = &loaded.file;
    if file.entries.is_empty() || file.scheme != EMBEDDING_SCHEME {
        return Ok(Vec::new());
    }
    let qv = embedder.embed_query(query)?;
    let mut hits: Vec<SearchHit> = file.entries.iter().map(|e| hit_for(e, &qv)).collect();
    hits.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    hits.truncate(k);
    Ok(hits)
}

fn hit_for(e: &IndexEntry, qv: &[f32]) -> SearchHit {
    let whole = cosine(qv, &e.vector);
    let best = e
        .passages
        .iter()
        .map(|p| (cosine(qv, &p.vector), p))
        .max_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let (score, snippet) = match best {
        Some((s, p)) => (s.max(whole), passage_snippet(&p.text)),
        None => (whole, e.snippet.clone()),
    };
    SearchHit {
        id: e.id.clone(),
        kind: e.kind.clone(),
        title: e.title.clone(),
        snippet,
        score,
    }
}

/// Search for the prompt path: the same scores as `search`, each with its
/// lift over the background and its word coverage, best `rank` first. Empty
/// until the index has background vectors (one written before them answers
/// nothing here and is rebuilt by the next refresh).
pub fn search_for_prompt(
    project_root: &str,
    prompt: &str,
    k: usize,
    embedder: &mut dyn Embedder,
) -> AppResult<Vec<PromptHit>> {
    let loaded = load_cached(&index_path(project_root)?);
    let file = &loaded.file;
    if file.entries.is_empty() || !file.current() {
        return Ok(Vec::new());
    }
    let qv = embedder.embed_query(prompt)?;
    let level = file
        .background
        .iter()
        .map(|v| cosine(&qv, v))
        .fold(f32::MIN, f32::max);

    // Each prompt word weighs as the logarithm of how rare it is among the
    // notes; a word no note has weighs most and can only lower coverage.
    let n = file.entries.len() as f32;
    let asked: HashSet<String> = words(prompt).collect();
    let weights: Vec<(&String, f32)> = asked
        .iter()
        .map(|w| {
            let df = loaded.words.iter().filter(|set| set.contains(w)).count() as f32;
            (w, ((n + 1.0) / (df + 0.5)).ln())
        })
        .collect();
    let total: f32 = weights.iter().map(|(_, x)| x).sum();

    let mut hits: Vec<PromptHit> = file
        .entries
        .iter()
        .zip(&loaded.words)
        .map(|(e, has)| {
            let hit = hit_for(e, &qv);
            let lift = hit.score - level;
            let found: f32 = weights
                .iter()
                .filter(|(w, _)| has.contains(*w))
                .map(|(_, x)| x)
                .sum();
            let coverage = if total > 0.0 { found / total } else { 0.0 };
            PromptHit {
                hit,
                lift,
                coverage,
                rank: lift + COVERAGE_WEIGHT * coverage,
            }
        })
        .collect();
    hits.sort_by(|a, b| {
        b.rank
            .partial_cmp(&a.rank)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    hits.truncate(k);
    Ok(hits)
}

/// Embedding input cap for a document as a whole: e5-small attends ~512
/// tokens anyway, and the head of a document is where its identity lives.
/// What comes after is covered by the passages.
const MAX_DOC_CHARS: usize = 2000;
/// How much of a source file is read into the index at all.
const MAX_SOURCE_CHARS: usize = 12_000;

fn clip_to(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_string()
    } else {
        text.chars().take(max).collect()
    }
}

fn clip(text: &str) -> String {
    clip_to(text, MAX_DOC_CHARS)
}

/// Gather everything indexable for a project: memory .md files (minus the
/// index) and skill/command/agent definitions, project- and user-level.
pub fn project_sources(project_root: &str) -> AppResult<Vec<SourceDoc>> {
    let root = Path::new(project_root);
    let mut out: Vec<SourceDoc> = Vec::new();

    let mem_dir = memory_dir_for(root)?;
    for m in memory_service::list(root)? {
        if m.is_index {
            continue;
        }
        let Ok(text) = fs::read_to_string(mem_dir.join(&m.name)) else {
            continue;
        };
        out.push(SourceDoc {
            id: format!("memory:{}", m.name),
            kind: "memory".into(),
            title: m
                .description
                .clone()
                .filter(|d| !d.is_empty())
                .unwrap_or_else(|| m.name.clone()),
            text: clip_to(&text, MAX_SOURCE_CHARS),
        });
    }

    for sk in skills_service::list(Some(root))? {
        let Ok(text) = fs::read_to_string(&sk.path) else {
            continue;
        };
        out.push(SourceDoc {
            id: format!("skill:{}:{}:{}", sk.kind, sk.source, sk.name),
            kind: "skill".into(),
            title: match &sk.description {
                Some(d) if !d.is_empty() => format!("{} — {}", sk.name, d),
                _ => sk.name.clone(),
            },
            text: clip_to(&text, MAX_SOURCE_CHARS),
        });
    }

    Ok(out)
}

/// Refresh the index from the project's current sources. Best-effort variant
/// for Coach flows: similarity is an enhancement there, never a reason to fail
/// an analysis (e.g. the model isn't downloaded yet and there's no network).
pub fn ensure_fresh(project_root: &str, embedder: &mut dyn Embedder) -> AppResult<ReindexReport> {
    let sources = project_sources(project_root)?;
    reindex(project_root, &sources, embedder)
}

/// Whether `sources` differ from what the index holds: another embedding
/// scheme or file format, a doc added or removed, a text or a title edited.
fn differs(file: &IndexFile, sources: &[SourceDoc]) -> bool {
    if !file.current() || file.entries.len() != sources.len() {
        return true;
    }
    let held: HashMap<&str, &IndexEntry> =
        file.entries.iter().map(|e| (e.id.as_str(), e)).collect();
    sources.iter().any(|d| match held.get(d.id.as_str()) {
        Some(e) => e.content_hash != hash_text(&d.text) || e.title != d.title,
        None => true,
    })
}

/// `ensure_fresh` for a caller that runs unasked and often (after a prompt):
/// reads the sources, and embeds and writes only when they changed. `None`
/// means the index already matched and nothing was touched — the model is not
/// even loaded.
pub fn refresh_if_stale(
    project_root: &str,
    embedder: &mut dyn Embedder,
) -> AppResult<Option<ReindexReport>> {
    let sources = project_sources(project_root)?;
    let held = load(&index_path(project_root)?);
    if held.entries.is_empty() && sources.is_empty() {
        return Ok(None);
    }
    if !differs(&held, &sources) {
        return Ok(None);
    }
    reindex(project_root, &sources, embedder).map(Some)
}

/// The single most similar indexed entry (optionally restricted to `kinds`)
/// for a free-form text, compared passage-vs-passage. None when the index is
/// empty or nothing clears `threshold`.
pub fn most_similar(
    project_root: &str,
    text: &str,
    kinds: &[&str],
    threshold: f32,
    embedder: &mut dyn Embedder,
) -> AppResult<Option<(String, f32)>> {
    let file = load(&index_path(project_root)?);
    if file.entries.is_empty() || file.scheme != EMBEDDING_SCHEME {
        return Ok(None);
    }
    let mut vecs = embedder.embed_passages(&[clip(text)])?;
    let Some(qv) = vecs.pop() else {
        return Ok(None);
    };
    let best = file
        .entries
        .iter()
        .filter(|e| kinds.is_empty() || kinds.contains(&e.kind.as_str()))
        .map(|e| (e.title.clone(), cosine(&qv, &e.vector)))
        .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    Ok(best.filter(|(_, score)| *score >= threshold))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimilarPair {
    pub a_id: String,
    pub a_title: String,
    pub b_id: String,
    pub b_title: String,
    pub score: f32,
}

/// Top similar memory pairs straight from the STORED vectors — no embedder,
/// exhaustive over the corpus (N is hundreds; N²/2 is nothing). This is what
/// points the curator at real merge candidates instead of asking an LLM to
/// eyeball the whole corpus.
pub fn similar_memory_pairs(
    project_root: &str,
    threshold: f32,
    max_pairs: usize,
) -> AppResult<Vec<SimilarPair>> {
    let file = load(&index_path(project_root)?);
    if file.scheme != EMBEDDING_SCHEME {
        return Ok(Vec::new());
    }
    let mems: Vec<&IndexEntry> = file.entries.iter().filter(|e| e.kind == "memory").collect();
    let mut pairs: Vec<SimilarPair> = Vec::new();
    for i in 0..mems.len() {
        for j in (i + 1)..mems.len() {
            let score = cosine(&mems[i].vector, &mems[j].vector);
            if score >= threshold {
                pairs.push(SimilarPair {
                    a_id: mems[i].id.clone(),
                    a_title: mems[i].title.clone(),
                    b_id: mems[j].id.clone(),
                    b_title: mems[j].title.clone(),
                    score,
                });
            }
        }
    }
    pairs.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    pairs.truncate(max_pairs);
    Ok(pairs)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Deterministic fake: maps each text to a small vector from its bytes, so
    /// identical texts collide and different texts (almost surely) don't.
    /// Counts calls to prove incremental reindexing skips unchanged docs.
    struct FakeEmbedder {
        calls: usize,
    }

    impl Embedder for FakeEmbedder {
        fn embed_passages(&mut self, texts: &[String]) -> AppResult<Vec<Vec<f32>>> {
            self.calls += texts.len();
            Ok(texts.iter().map(|t| fake_vec(t)).collect())
        }
        fn embed_query(&mut self, text: &str) -> AppResult<Vec<f32>> {
            Ok(fake_vec(text))
        }
    }

    fn fake_vec(text: &str) -> Vec<f32> {
        let h = hash_text(text);
        (0..8)
            .map(|i| (((h >> (i * 8)) & 0xff) as f32) - 128.0)
            .collect()
    }

    fn doc(id: &str, text: &str) -> SourceDoc {
        SourceDoc {
            id: id.into(),
            kind: "memory".into(),
            title: id.into(),
            text: text.into(),
        }
    }

    #[test]
    fn differs_sees_every_kind_of_change_and_nothing_else() {
        let entry = |d: &SourceDoc| IndexEntry {
            id: d.id.clone(),
            kind: d.kind.clone(),
            title: d.title.clone(),
            snippet: snippet_of(&d.text),
            content_hash: hash_text(&d.text),
            vector: fake_vec(&d.text),
            passages: Vec::new(),
        };
        let sources = vec![doc("a", "alpha"), doc("b", "beta")];
        let file = |scheme: &str| IndexFile {
            scheme: scheme.to_string(),
            format: INDEX_FORMAT,
            background: vec![vec![0.0]; BACKGROUND.len()],
            entries: sources.iter().map(entry).collect(),
        };
        assert!(!differs(&file(EMBEDDING_SCHEME), &sources));
        // Order is not a change.
        let swapped = vec![doc("b", "beta"), doc("a", "alpha")];
        assert!(!differs(&file(EMBEDDING_SCHEME), &swapped));
        assert!(differs(&file("another-model"), &sources));
        // An index written before passages is rebuilt.
        let mut old = file(EMBEDDING_SCHEME);
        old.format = 1;
        assert!(differs(&old, &sources));
        assert!(differs(&file(EMBEDDING_SCHEME), &[doc("a", "alpha")]));
        assert!(differs(
            &file(EMBEDDING_SCHEME),
            &[doc("a", "alpha"), doc("c", "beta")]
        ));
        assert!(differs(
            &file(EMBEDDING_SCHEME),
            &[doc("a", "alpha edited"), doc("b", "beta")]
        ));
        let mut retitled = sources.clone();
        retitled[0].title = "a new description".into();
        assert!(differs(&file(EMBEDDING_SCHEME), &retitled));
    }

    #[test]
    fn passages_follow_the_document_structure() {
        let para = |word: &str, n: usize| vec![word; n].join(" ");
        let note = format!(
            "---\nname: deploy\ndescription: how we deploy\n---\n# Deploy\n\n{}\n\n## Rollback\n\n{}\n\n```sh\n# not a heading\n\nmake rollback\n```\n\n## Tiny\n\nshort\n\n## After tiny\n\n{}\n",
            para("alpha", 60),
            para("beta", 60),
            para("gamma", 60)
        );
        let got = split_passages(&note);
        // Front matter is not a passage; a heading stays with its text.
        assert!(got[0].starts_with("# Deploy\nalpha"), "{:?}", got[0]);
        assert!(!got.iter().any(|p| p.contains("description:")));
        // The fenced block is whole and sits in the section it belongs to.
        let rollback = got.iter().find(|p| p.starts_with("## Rollback")).unwrap();
        assert!(rollback.contains("# not a heading\n\nmake rollback\n```"));
        // A section too small to stand alone joins the next one.
        let tiny = got.iter().find(|p| p.contains("## Tiny")).unwrap();
        assert!(tiny.contains("## After tiny"));
        assert!(got.iter().all(|p| char_len(p) <= PASSAGE_MAX_CHARS));

        // A paragraph longer than a passage is cut between words, and a
        // document never yields more than its share.
        let long = para("delta", 4000);
        let got = split_passages(&long);
        assert_eq!(got.len(), MAX_PASSAGES);
        assert!(char_len(&long) > MAX_PASSAGES * PASSAGE_MAX_CHARS);
        assert!(got
            .iter()
            .all(|p| char_len(p) <= PASSAGE_MAX_CHARS && p.ends_with("delta")));
        // An unbroken run is cut too.
        assert!(split_passages(&"x".repeat(1500))
            .iter()
            .all(|p| char_len(p) <= PASSAGE_MAX_CHARS));
        assert!(split_passages("").is_empty());
        assert!(split_passages("---\nname: only\n---\n").is_empty());
    }

    /// With the real model: the answer sits in the third section of a long
    /// note, beyond what the document vector reads. Prints the scores: note
    /// how high an unrelated prompt lands, which is why the injection gate
    /// does not use a fixed floor.
    /// `cargo test --lib real_model_finds_a_passage -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_model_finds_a_passage_deep_in_a_long_note() {
        let _env = crate::test_support::lock_env();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let data = std::env::temp_dir().join(format!("ac-semreal-{}-{nanos}", std::process::id()));
        let prev = std::env::var("XDG_DATA_HOME").ok();
        std::env::set_var("XDG_DATA_HOME", &data);
        let root = format!("/proj/real-{nanos}");

        let filler = "The service is written in Rust and built with cargo. Formatting is \
            checked in CI, warnings are errors, and every pull request needs a sign-off. ";
        let runbook = format!(
            "---\nname: runbook\ndescription: operations runbook\n---\n# Building\n\n{}\n\n\
             ## Code review\n\n{}\n\n## Database\n\nThe staging database listens on port 6543, \
             not the default 5432, because the host already runs another Postgres. Migrations \
             run with `make migrate-staging`.\n\n## Releases\n\n{}\n",
            filler.repeat(14),
            filler.repeat(14),
            filler.repeat(6)
        );
        let sources = vec![
            SourceDoc {
                id: "memory:runbook.md".into(),
                kind: "memory".into(),
                title: "operations runbook".into(),
                text: runbook,
            },
            SourceDoc {
                id: "memory:style.md".into(),
                kind: "memory".into(),
                title: "interface style".into(),
                text: "Buttons use the primitives in src/ui. No raw hex colours; text must \
                       reach WCAG AA in both themes."
                    .into(),
            },
            SourceDoc {
                id: "memory:voice.md".into(),
                kind: "memory".into(),
                title: "voice mode".into(),
                text: "Dictation uses Whisper locally. The microphone button lives in the \
                       composer and the transcript is never sent anywhere."
                    .into(),
            },
        ];
        let run = || -> AppResult<()> {
            let mut emb = crate::services::embedding_service::CandleEmbedder::new();
            reindex(&root, &sources, &mut emb)?;
            for q in [
                "which port does the staging database use?",
                "en qué puerto escucha la base de datos de staging",
                "the migration fails to connect to postgres on staging",
            ] {
                let hits = search(&root, q, 3, &mut emb)?;
                for h in &hits {
                    println!("{:.3}  {}  <- {q}", h.score, h.id);
                }
                assert_eq!(hits[0].id, "memory:runbook.md", "{q}");
                assert!(hits[0].snippet.contains("6543"), "{q}: {}", hits[0].snippet);
            }
            // Nothing in the corpus is about this: printed to see how far
            // below the relevant scores an unrelated prompt lands.
            for h in search(&root, "write a haiku about the sea", 3, &mut emb)? {
                println!("{:.3}  {}  <- unrelated", h.score, h.id);
            }
            Ok(())
        };
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));
        match prev {
            Some(v) => std::env::set_var("XDG_DATA_HOME", v),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
        fs::remove_dir_all(&data).ok();
        match result {
            Ok(inner) => inner.unwrap(),
            Err(p) => std::panic::resume_unwind(p),
        }
    }

    /// One test fn: exercises the whole lifecycle against a real temp index
    /// dir (serialized via the shared env lock — index_dir uses the global
    /// data dir).
    #[test]
    fn reindex_is_incremental_and_search_ranks_by_similarity() {
        let _env = crate::test_support::lock_env();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let data = std::env::temp_dir().join(format!("ac-semidx-{}-{nanos}", std::process::id()));
        let prev = std::env::var("XDG_DATA_HOME").ok();
        std::env::set_var("XDG_DATA_HOME", &data);
        let root = format!("/proj/semantic-{nanos}");

        let run = || -> AppResult<()> {
            let mut emb = FakeEmbedder { calls: 0 };

            // Fresh build embeds everything.
            let sources = vec![doc("a", "alpha text"), doc("b", "beta text")];
            let r = reindex(&root, &sources, &mut emb)?;
            assert_eq!((r.indexed, r.reused, r.removed, r.total), (2, 0, 0, 2));
            // A short doc is embedded once. The background sentences are
            // embedded with the first build.
            let first = 2 + BACKGROUND.len();
            assert_eq!(emb.calls, first);

            // Unchanged sources: zero embedder calls, everything reused.
            let r = reindex(&root, &sources, &mut emb)?;
            assert_eq!((r.indexed, r.reused, r.removed), (0, 2, 0));
            assert_eq!(emb.calls, first, "unchanged docs must not re-embed");

            // One edit + one removal + one addition.
            let sources = vec![doc("a", "alpha text EDITED"), doc("c", "gamma text")];
            let r = reindex(&root, &sources, &mut emb)?;
            assert_eq!((r.indexed, r.reused, r.removed, r.total), (2, 0, 2, 2));

            // Search: the exact text is the (near-certain) top hit; k caps.
            let hits = search(&root, "alpha text EDITED", 10, &mut emb)?;
            assert_eq!(hits.len(), 2);
            assert_eq!(hits[0].id, "a");
            assert!(hits[0].score > hits[1].score);
            let hits = search(&root, "anything", 1, &mut emb)?;
            assert_eq!(hits.len(), 1);

            // A long note answers with the passage that matched, not its
            // head. The fake embedder makes identical texts identical
            // vectors, so the query is the exact embedded form of section 3.
            let filler = |w: &str| vec![w; 70].join(" ");
            let third = format!("## Ports\n{}", filler("port"));
            let long = format!(
                "# Setup\n{}\n\n## Env\n{}\n\n{third}\n",
                filler("setup"),
                filler("env")
            );
            let mut with_long = sources.clone();
            with_long.push(doc("long", &long));
            reindex(&root, &with_long, &mut emb)?;
            let hits = search(&root, &passage_input("long", &third), 10, &mut emb)?;
            assert_eq!(hits[0].id, "long");
            assert!(hits[0].score > 0.999);
            assert!(
                hits[0].snippet.starts_with("## Ports port"),
                "{}",
                hits[0].snippet
            );
            // The prompt path sees the same hit with its evidence: far above
            // the background, every word of the prompt found in the note.
            let asked = search_for_prompt(&root, &passage_input("long", &third), 10, &mut emb)?;
            assert_eq!(asked[0].hit.id, "long");
            assert!(asked[0].lift > 0.0, "{}", asked[0].lift);
            assert!(asked[0].coverage > 0.99, "{}", asked[0].coverage);
            assert!(asked[1].coverage < 0.5, "{}", asked[1].coverage);
            assert!(asked[0].rank > asked[1].rank);
            // A prompt with no word a note could hold has no coverage.
            let asked = search_for_prompt(&root, "ok", 10, &mut emb)?;
            assert!(asked.iter().all(|h| h.coverage == 0.0));
            reindex(&root, &sources, &mut emb)?;

            // Unknown project: empty, not an error.
            assert!(search_for_prompt("/proj/none", "q", 5, &mut emb)?.is_empty());
            assert!(search("/proj/none", "q", 5, &mut emb)?.is_empty());

            // most_similar: exact text is the hit; threshold and kind filters gate.
            let hit = most_similar(&root, "alpha text EDITED", &["memory"], 0.9, &mut emb)?;
            assert_eq!(hit.map(|(t, _)| t), Some("a".to_string()));
            assert!(most_similar(&root, "alpha text EDITED", &["skill"], 0.9, &mut emb)?.is_none());

            // similar_memory_pairs: add a duplicate-content doc — identical
            // fake vectors → a perfect pair; the unrelated doc pairs with
            // nothing at a high threshold.
            let sources = vec![
                doc("a", "alpha text EDITED"),
                doc("dup", "alpha text EDITED"),
                doc("c", "gamma text"),
            ];
            reindex(&root, &sources, &mut emb)?;
            let pairs = similar_memory_pairs(&root, 0.999, 10)?;
            assert_eq!(pairs.len(), 1);
            assert!(pairs[0].score > 0.999);
            let ids = [pairs[0].a_id.as_str(), pairs[0].b_id.as_str()];
            assert!(ids.contains(&"a") && ids.contains(&"dup"));
            Ok(())
        };
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));

        match prev {
            Some(v) => std::env::set_var("XDG_DATA_HOME", v),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
        fs::remove_dir_all(&data).ok();
        match result {
            Ok(inner) => inner.unwrap(),
            Err(p) => std::panic::resume_unwind(p),
        }
    }
}
