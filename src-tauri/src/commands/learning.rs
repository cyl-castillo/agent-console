use tauri::State;

use crate::error::{AppError, AppResult};
use crate::services::activity_service::ActivityEvent;
use crate::services::learning_service::{self, CurationResult, ReflectionResult};
use crate::services::{advisor_service, memory_service, skills_service};
use crate::state::AppState;

/// Default activity window for a reflection pass: enough recent events to find
/// real patterns without an unbounded prompt.
const DEFAULT_WINDOW: usize = 400;

fn project_root(state: &State<'_, AppState>) -> AppResult<std::path::PathBuf> {
    state
        .inner
        .lock()
        .project
        .as_ref()
        .map(|p| p.root.clone())
        .ok_or_else(|| AppError::Other("no project open".into()))
}

/// Reflect over recent recorded activity and return improvement suggestions.
#[tauri::command]
pub async fn learning_reflect(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<ReflectionResult> {
    let root = project_root(&state)?;
    let events = state.activity.list(
        &root.to_string_lossy(),
        Some(limit.unwrap_or(DEFAULT_WINDOW)),
    )?;
    // Offload the blocking `claude -p` call so we don't stall the runtime.
    tokio::task::spawn_blocking(move || learning_service::reflect(&root, &events))
        .await
        .map_err(|e| AppError::Other(format!("reflection task panicked: {e}")))?
}

/// Curate the existing skill/memory corpus and return improvement suggestions.
/// Read-only: it never mutates the corpus — the UI applies accepted suggestions.
#[tauri::command]
pub async fn learning_curate(state: State<'_, AppState>) -> AppResult<CurationResult> {
    let root = project_root(&state)?;
    // The curator weighs skills by how often they were invoked; reuse the same
    // ledger window the reflection pass reads.
    let events = state
        .activity
        .list(&root.to_string_lossy(), Some(DEFAULT_WINDOW))?;
    // Offload the blocking `claude -p` call so we don't stall the runtime.
    tokio::task::spawn_blocking(move || learning_service::curate(&root, &events))
        .await
        .map_err(|e| AppError::Other(format!("curation task panicked: {e}")))?
}

/// Read back the raw activity ledger (most recent first), for inspection.
#[tauri::command(async)]
pub fn activity_list(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<ActivityEvent>> {
    let root = project_root(&state)?;
    let mut events = state.activity.list(&root.to_string_lossy(), limit)?;
    events.reverse(); // newest first for display
    Ok(events)
}

/// Materialize an accepted "skill" suggestion. Learned skills are project-scoped
/// (they came from this project's activity), reusing the Advisor's writer.
#[tauri::command(async)]
pub fn learning_create_skill(
    state: State<'_, AppState>,
    name: String,
    skill_md_content: String,
) -> AppResult<String> {
    let root = project_root(&state)?;
    let path = advisor_service::create_skill(&root, "project", &name, &skill_md_content, "coach")?;
    Ok(path.display().to_string())
}

/// Materialize an accepted "plugin" suggestion: scaffold a shareable plugin in
/// the user's skills dir (auto-loads as `<name>@skills-dir` next session).
#[tauri::command(async)]
pub fn learning_create_plugin(
    name: String,
    description: String,
    skill_md: String,
) -> AppResult<String> {
    let stamped = crate::services::provenance::stamp(&skill_md, "coach");
    let path = crate::services::plugins_service::scaffold_plugin(&name, &description, &stamped)?;
    Ok(path.display().to_string())
}

/// Materialize an accepted "memory" suggestion into the project's memory dir.
///
/// `proposed_by` is set when the note came from an agent's `memory_propose`
/// and the human accepted it in the Inbox: the file is stamped with that
/// agent instead of the coach, and it never replaces a note that is already
/// there — an agent picks the title, and a title must not be a way to
/// overwrite what the user wrote.
#[tauri::command(async)]
pub fn learning_save_memory(
    state: State<'_, AppState>,
    name: String,
    content: String,
    proposed_by: Option<String>,
) -> AppResult<String> {
    let root = project_root(&state)?;
    let file = memory_file_name(&name)?;
    let (file, by) = match proposed_by.as_deref().map(agent_label) {
        Some(by) => (free_memory_name(&root, &file)?, by),
        None => (file, "coach".to_string()),
    };
    let stamped = crate::services::provenance::stamp(&content, &by);
    let path = memory_service::write(&root, &file, &stamped)?;
    Ok(path.display().to_string())
}

/// `agent:<caller>` for a provenance stamp: the caller is whatever the agent
/// was started with, so only what a front matter value can hold is kept.
fn agent_label(caller: &str) -> String {
    let clean: String = caller
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .take(40)
        .collect();
    if clean.is_empty() {
        "agent".to_string()
    } else {
        format!("agent:{clean}")
    }
}

/// `file` if no note has that name, else the first of `stem-2.md`,
/// `stem-3.md`… that is free.
fn free_memory_name(root: &std::path::Path, file: &str) -> AppResult<String> {
    let taken: std::collections::HashSet<String> = memory_service::list(root)?
        .into_iter()
        .map(|m| m.name.to_lowercase())
        .collect();
    if !taken.contains(&file.to_lowercase()) {
        return Ok(file.to_string());
    }
    let stem = file.strip_suffix(".md").unwrap_or(file);
    (2..1000)
        .map(|n| format!("{stem}-{n}.md"))
        .find(|candidate| !taken.contains(&candidate.to_lowercase()))
        .ok_or_else(|| AppError::InvalidArgument(format!("no free name for memory '{file}'")))
}

/// Model-proposed memory names become file names: slugify the stem so a title
/// like "deploy: fixy" saves as `deploy--fixy.md` instead of failing on
/// Windows (os error 123), and keep the `.md` the service requires.
fn memory_file_name(name: &str) -> AppResult<String> {
    let stem = name.strip_suffix(".md").unwrap_or(name);
    let slug = crate::services::fs_names::sanitize_slug(stem);
    if slug.is_empty() {
        return Err(AppError::InvalidArgument(format!(
            "memory name has no usable characters: {name}"
        )));
    }
    Ok(format!("{slug}.md"))
}

/// Apply a reflect "profile" suggestion: append the proposed line to the
/// user's global work profile. Validates the section against the known set —
/// a hallucinated heading must not spawn arbitrary sections.
#[tauri::command(async)]
pub fn learning_apply_profile(section: String, line: String) -> AppResult<()> {
    const SECTIONS: [&str; 3] = ["## Conventions", "## Cadence", "## Recurring corrections"];
    if !SECTIONS.contains(&section.trim()) {
        return Err(AppError::InvalidArgument(format!(
            "unknown profile section: {section}"
        )));
    }
    crate::services::work_profile::append_line(&section, &line)
}

fn unknown_kind(kind: &str) -> AppError {
    AppError::InvalidArgument(format!("unknown target kind: {kind}"))
}

/// Apply a curation "refactor": overwrite a single entry's content in place.
#[tauri::command(async)]
pub fn learning_apply_refactor(
    state: State<'_, AppState>,
    target_kind: String,
    name: String,
    new_content: String,
) -> AppResult<String> {
    let root = project_root(&state)?;
    let stamped = crate::services::provenance::stamp(&new_content, "curator");
    let path = match target_kind.as_str() {
        "skill" => skills_service::write(&root, &name, &stamped)?,
        "memory" => memory_service::write(&root, &name, &stamped)?,
        other => return Err(unknown_kind(other)),
    };
    Ok(path.display().to_string())
}

/// Apply a curation "merge": write the consolidated entry, then archive every
/// source it replaced (except the surviving name, which the write overwrote).
#[tauri::command(async)]
pub fn learning_apply_merge(
    state: State<'_, AppState>,
    target_kind: String,
    targets: Vec<String>,
    new_name: String,
    new_content: String,
) -> AppResult<String> {
    let root = project_root(&state)?;
    let new_content = crate::services::provenance::stamp(&new_content, "curator");
    // The merged name is model-proposed: slugify it BEFORE writing (Windows
    // rejects `:` etc. with os error 123) and compare targets against the
    // final name so the survivor is never archived.
    let path = match target_kind.as_str() {
        "skill" => {
            let new_name = crate::services::fs_names::sanitize_slug(&new_name);
            let p = skills_service::write(&root, &new_name, &new_content)?;
            for t in targets.iter().filter(|t| *t != &new_name) {
                skills_service::archive(&root, t)?;
            }
            p
        }
        "memory" => {
            let new_name = memory_file_name(&new_name)?;
            let p = memory_service::write(&root, &new_name, &new_content)?;
            for t in targets.iter().filter(|t| *t != &new_name) {
                memory_service::archive(&root, t)?;
            }
            p
        }
        other => return Err(unknown_kind(other)),
    };
    Ok(path.display().to_string())
}

/// Apply a curation "archive": retire an obsolete/redundant entry (reversible).
#[tauri::command(async)]
pub fn learning_apply_archive(
    state: State<'_, AppState>,
    target_kind: String,
    name: String,
) -> AppResult<String> {
    let root = project_root(&state)?;
    let path = match target_kind.as_str() {
        "skill" => skills_service::archive(&root, &name)?,
        "memory" => memory_service::archive(&root, &name)?,
        other => return Err(unknown_kind(other)),
    };
    Ok(path.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_label_holds_only_what_a_stamp_can() {
        assert_eq!(agent_label("claude-desktop"), "agent:claude-desktop");
        assert_eq!(
            agent_label("x\ngenerated-by: user"),
            "agent:xgenerated-byuser"
        );
        assert_eq!(agent_label("   "), "agent");
        assert_eq!(agent_label(&"a".repeat(100)).len(), "agent:".len() + 40);
    }
}
