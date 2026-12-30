use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub root: PathBuf,
    pub name: String,
    pub language: Option<String>,
    pub framework: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileNode {
    pub name: String,
    pub path: PathBuf,
    pub is_dir: bool,
    /// `None` means "not loaded yet". Empty vec means "loaded, no children".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<FileNode>>,
}

/// Folders we never descend into when scanning a repo.
const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".venv",
    "venv",
    "__pycache__",
    ".idea",
    ".vscode",
    ".gradle",
];

pub fn open_project(path: &Path) -> AppResult<Project> {
    if !path.exists() {
        return Err(AppError::NotFound(path.display().to_string()));
    }
    if !path.is_dir() {
        return Err(AppError::NotADirectory(path.display().to_string()));
    }

    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "project".to_string());

    let (language, framework) = detect_stack(path);

    Ok(Project {
        root: path.to_path_buf(),
        name,
        language,
        framework,
    })
}

/// Read the repo tree, lazily — children are populated up to `depth` levels.
pub fn read_tree(root: &Path, depth: usize) -> AppResult<FileNode> {
    if !root.exists() {
        return Err(AppError::NotFound(root.display().to_string()));
    }
    build_node(root, depth)
}

fn build_node(path: &Path, depth: usize) -> AppResult<FileNode> {
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string());
    let is_dir = path.is_dir();
    build_node_known(path.to_path_buf(), name, is_dir, depth)
}

/// Build a node when the caller already knows `name` and `is_dir`, so we don't
/// re-`stat()` the path. On Windows every `stat`/`read_dir` is intercepted by
/// Defender, so the previous double-stat (one in the loop, one on recursion)
/// roughly doubled the cost of the project-open tree read.
fn build_node_known(
    path: PathBuf,
    name: String,
    is_dir: bool,
    depth: usize,
) -> AppResult<FileNode> {
    let children = if is_dir && depth > 0 {
        let mut entries: Vec<FileNode> = Vec::new();
        let read = std::fs::read_dir(&path)?;
        for entry in read.flatten() {
            let entry_path = entry.path();
            let entry_name = entry.file_name().to_string_lossy().to_string();
            // One stat per child (follows symlinks, as before); the result is
            // threaded into the recursive call so it isn't computed twice.
            let child_is_dir = entry_path.is_dir();

            // Skip ignored directories.
            if child_is_dir && IGNORED_DIRS.contains(&entry_name.as_str()) {
                continue;
            }

            entries.push(build_node_known(
                entry_path,
                entry_name,
                child_is_dir,
                depth - 1,
            )?);
        }
        // Dirs first, then alphabetic.
        entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        });
        Some(entries)
    } else {
        // Either a file, or an unloaded (expandable) directory at depth 0.
        None
    };

    Ok(FileNode {
        name,
        path,
        is_dir,
        children,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceContext {
    pub root: PathBuf,
    pub language: Option<String>,
    pub framework: Option<String>,
    pub file_count: usize,
    pub package_scripts: Vec<String>,
    pub entry_points: Vec<String>,
    pub readme_preview: Option<String>,
}

pub fn workspace_context(root: &Path) -> AppResult<WorkspaceContext> {
    if !root.is_dir() {
        return Err(AppError::NotADirectory(root.display().to_string()));
    }
    let (language, framework) = detect_stack(root);

    // Quick file-count walk (capped, ignored dirs skipped).
    let mut file_count = 0usize;
    let walker = walkdir::WalkDir::new(root)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !(e.file_type().is_dir() && IGNORED_DIRS.contains(&name.as_ref()))
        });
    for entry in walker.flatten().take(20_000) {
        if entry.file_type().is_file() {
            file_count += 1;
        }
    }

    let package_scripts = read_package_scripts(root);
    let entry_points = detect_entry_points(root);
    let readme_preview = read_readme_preview(root);

    Ok(WorkspaceContext {
        root: root.to_path_buf(),
        language,
        framework,
        file_count,
        package_scripts,
        entry_points,
        readme_preview,
    })
}

fn read_package_scripts(root: &Path) -> Vec<String> {
    let pkg = root.join("package.json");
    if !pkg.exists() {
        return Vec::new();
    }
    let Ok(txt) = std::fs::read_to_string(&pkg) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) else {
        return Vec::new();
    };
    let Some(scripts) = v.get("scripts").and_then(|s| s.as_object()) else {
        return Vec::new();
    };
    scripts.keys().cloned().collect()
}

fn detect_entry_points(root: &Path) -> Vec<String> {
    let candidates = [
        "src/main.rs",
        "src/lib.rs",
        "src/index.ts",
        "src/index.tsx",
        "src/main.ts",
        "src/main.tsx",
        "src/index.js",
        "src/main.js",
        "main.py",
        "app.py",
        "src/main.py",
        "main.go",
        "cmd/main.go",
        "src/main/java", // dir, indicates Java entry tree
    ];
    candidates
        .iter()
        .filter(|p| root.join(p).exists())
        .map(|p| (*p).to_string())
        .collect()
}

fn read_readme_preview(root: &Path) -> Option<String> {
    for name in ["README.md", "README.MD", "Readme.md", "readme.md", "README"] {
        let p = root.join(name);
        if !p.exists() {
            continue;
        }
        let txt = std::fs::read_to_string(&p).ok()?;
        let trimmed: String = txt
            .lines()
            .skip_while(|l| l.starts_with('#') || l.trim().is_empty())
            .take(3)
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(280)
            .collect();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    None
}

/// Best-effort detection based on marker files at the project root.
fn detect_stack(root: &Path) -> (Option<String>, Option<String>) {
    let has = |f: &str| root.join(f).exists();

    if has("package.json") {
        let framework = if has("next.config.js") || has("next.config.ts") || has("next.config.mjs")
        {
            Some("next".into())
        } else if has("vite.config.ts") || has("vite.config.js") {
            Some("vite".into())
        } else if has("svelte.config.js") {
            Some("svelte".into())
        } else if has("nuxt.config.ts") {
            Some("nuxt".into())
        } else {
            Some("node".into())
        };
        return (Some("javascript".into()), framework);
    }
    if has("pom.xml") {
        return (Some("java".into()), Some("maven".into()));
    }
    if has("build.gradle") || has("build.gradle.kts") {
        let lang = if has("build.gradle.kts") {
            "kotlin"
        } else {
            "java"
        };
        return (Some(lang.into()), Some("gradle".into()));
    }
    if has("Cargo.toml") {
        return (Some("rust".into()), Some("cargo".into()));
    }
    if has("requirements.txt") || has("pyproject.toml") || has("setup.py") {
        let framework = if has("pyproject.toml") {
            Some("poetry-or-pep621".into())
        } else {
            Some("pip".into())
        };
        return (Some("python".into()), framework);
    }
    if has("go.mod") {
        return (Some("go".into()), Some("gomod".into()));
    }
    (None, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let p =
                std::env::temp_dir().join(format!("ac-pm-{tag}-{}-{nanos}", std::process::id()));
            fs::create_dir_all(&p).unwrap();
            TempDir(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
        /// Write `rel` under the temp dir, creating its parent folders.
        fn file(&self, rel: &str, body: &str) {
            let p = self.0.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, body).unwrap();
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn stack_of(markers: &[&str]) -> (Option<String>, Option<String>) {
        let dir = TempDir::new("stack");
        for m in markers {
            dir.file(m, "");
        }
        detect_stack(dir.path())
    }

    fn pair(lang: &str, framework: &str) -> (Option<String>, Option<String>) {
        (Some(lang.to_string()), Some(framework.to_string()))
    }

    #[test]
    fn detect_stack_reads_the_marker_files_at_the_root() {
        assert_eq!(stack_of(&[]), (None, None));
        assert_eq!(stack_of(&["package.json"]), pair("javascript", "node"));
        for next in ["next.config.js", "next.config.ts", "next.config.mjs"] {
            assert_eq!(
                stack_of(&["package.json", next]),
                pair("javascript", "next"),
                "{next}"
            );
        }
        for vite in ["vite.config.ts", "vite.config.js"] {
            assert_eq!(
                stack_of(&["package.json", vite]),
                pair("javascript", "vite"),
                "{vite}"
            );
        }
        assert_eq!(
            stack_of(&["package.json", "svelte.config.js"]),
            pair("javascript", "svelte")
        );
        assert_eq!(
            stack_of(&["package.json", "nuxt.config.ts"]),
            pair("javascript", "nuxt")
        );
        assert_eq!(stack_of(&["pom.xml"]), pair("java", "maven"));
        assert_eq!(stack_of(&["build.gradle"]), pair("java", "gradle"));
        assert_eq!(stack_of(&["build.gradle.kts"]), pair("kotlin", "gradle"));
        assert_eq!(stack_of(&["Cargo.toml"]), pair("rust", "cargo"));
        assert_eq!(stack_of(&["requirements.txt"]), pair("python", "pip"));
        assert_eq!(stack_of(&["setup.py"]), pair("python", "pip"));
        assert_eq!(
            stack_of(&["pyproject.toml"]),
            pair("python", "poetry-or-pep621")
        );
        assert_eq!(
            stack_of(&["requirements.txt", "pyproject.toml"]),
            pair("python", "poetry-or-pep621")
        );
        assert_eq!(stack_of(&["go.mod"]), pair("go", "gomod"));
    }

    #[test]
    fn detect_stack_prefers_package_json_and_a_bundler_config_alone_is_not_a_stack() {
        // A Tauri-style repo has both: the JavaScript side wins.
        assert_eq!(
            stack_of(&["package.json", "Cargo.toml", "vite.config.ts"]),
            pair("javascript", "vite")
        );
        // Next is checked before Vite.
        assert_eq!(
            stack_of(&["package.json", "vite.config.ts", "next.config.js"]),
            pair("javascript", "next")
        );
        // Without package.json the framework markers mean nothing.
        assert_eq!(stack_of(&["vite.config.ts"]), (None, None));
        // A marker below the root is not looked at.
        assert_eq!(stack_of(&["backend/Cargo.toml"]), (None, None));
    }

    #[test]
    fn open_project_names_the_folder_and_rejects_what_is_not_one() {
        let dir = TempDir::new("open");
        dir.file("my-app/Cargo.toml", "");
        dir.file("notes.txt", "x");

        let root = dir.path().join("my-app");
        let project = open_project(&root).unwrap();
        assert_eq!(project.root, root);
        assert_eq!(project.name, "my-app");
        assert_eq!(project.language.as_deref(), Some("rust"));
        assert_eq!(project.framework.as_deref(), Some("cargo"));

        let missing = dir.path().join("gone");
        assert!(matches!(
            open_project(&missing),
            Err(AppError::NotFound(p)) if p == missing.display().to_string()
        ));
        let file = dir.path().join("notes.txt");
        assert!(matches!(
            open_project(&file),
            Err(AppError::NotADirectory(p)) if p == file.display().to_string()
        ));
    }

    #[test]
    fn read_tree_loads_to_the_asked_depth_dirs_first_without_ignored_folders() {
        let dir = TempDir::new("tree");
        dir.file("src/main.rs", "");
        dir.file("src/deep/mod.rs", "");
        dir.file("Zeta.md", "");
        dir.file("alpha.txt", "");
        dir.file("Docs/guide.md", "");
        dir.file("node_modules/pkg/index.js", "");
        dir.file(".git/HEAD", "");
        dir.file("target/debug/app", "");
        // A *file* with an ignored name is kept: only folders are skipped.
        dir.file("src/build", "");

        // Depth 0: the root itself, not loaded.
        let root = read_tree(dir.path(), 0).unwrap();
        assert!(root.is_dir);
        assert_eq!(root.path, dir.path());
        assert!(root.children.is_none());

        // Depth 1: folders first, then files, each group ignoring case.
        let root = read_tree(dir.path(), 1).unwrap();
        let children = root.children.unwrap();
        let names: Vec<&str> = children.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["Docs", "src", "alpha.txt", "Zeta.md"]);
        assert!(children[0].is_dir && children[1].is_dir);
        assert!(!children[2].is_dir && !children[3].is_dir);
        // Folders one level down are expandable, not loaded; files never have children.
        assert!(children.iter().all(|c| c.children.is_none()));
        assert_eq!(children[1].path, dir.path().join("src"));

        // Depth 2 loads `src`, and leaves `src/deep` unloaded.
        let root = read_tree(dir.path(), 2).unwrap();
        let children = root.children.unwrap();
        let src = children.iter().find(|c| c.name == "src").unwrap();
        let src_children = src.children.as_ref().unwrap();
        let names: Vec<&str> = src_children.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["deep", "build", "main.rs"]);
        assert!(src_children[0].children.is_none());
        assert!(!src_children[1].is_dir);
    }

    #[test]
    fn read_tree_of_an_empty_folder_is_loaded_and_empty_and_a_missing_root_is_an_error() {
        let dir = TempDir::new("tree-empty");
        let root = read_tree(dir.path(), 1).unwrap();
        assert_eq!(root.children.map(|c| c.len()), Some(0));

        // A file as root is a leaf whatever the depth.
        dir.file("only.txt", "x");
        let leaf = read_tree(&dir.path().join("only.txt"), 3).unwrap();
        assert!(!leaf.is_dir);
        assert_eq!(leaf.name, "only.txt");
        assert!(leaf.children.is_none());

        let missing = dir.path().join("gone");
        assert!(matches!(
            read_tree(&missing, 1),
            Err(AppError::NotFound(p)) if p == missing.display().to_string()
        ));
    }

    #[test]
    fn file_node_serializes_camel_case_and_omits_unloaded_children() {
        let unloaded = FileNode {
            name: "src".into(),
            path: PathBuf::from("/p/src"),
            is_dir: true,
            children: None,
        };
        let v = serde_json::to_value(&unloaded).unwrap();
        assert_eq!(v["isDir"], true);
        assert!(v.get("children").is_none());

        let loaded = FileNode {
            children: Some(Vec::new()),
            ..unloaded
        };
        let v = serde_json::to_value(&loaded).unwrap();
        assert_eq!(v["children"], serde_json::json!([]));
    }

    #[test]
    fn workspace_context_summarizes_the_repo() {
        let dir = TempDir::new("ctx");
        dir.file(
            "package.json",
            r#"{"name":"x","scripts":{"build":"vite build","test":"vitest"}}"#,
        );
        dir.file("vite.config.ts", "");
        dir.file("src/main.tsx", "");
        dir.file("src/index.ts", "");
        dir.file("src/lib/util.ts", "");
        dir.file(
            "README.md",
            "# Title\n\n## Sub\nFirst line.\nSecond line.\nThird line.\nFourth line.\n",
        );
        // Not counted: inside ignored folders.
        dir.file("node_modules/pkg/index.js", "");
        dir.file("dist/bundle.js", "");
        dir.file(".git/HEAD", "");

        let ctx = workspace_context(dir.path()).unwrap();
        assert_eq!(ctx.root, dir.path());
        assert_eq!(ctx.language.as_deref(), Some("javascript"));
        assert_eq!(ctx.framework.as_deref(), Some("vite"));
        // package.json, vite.config.ts, README.md and the three under src/.
        assert_eq!(ctx.file_count, 6);
        let mut scripts = ctx.package_scripts.clone();
        scripts.sort();
        assert_eq!(scripts, ["build", "test"]);
        assert_eq!(ctx.entry_points, ["src/index.ts", "src/main.tsx"]);
        assert_eq!(
            ctx.readme_preview.as_deref(),
            Some("First line. Second line. Third line.")
        );

        let serialized = serde_json::to_value(&ctx).unwrap();
        for key in [
            "fileCount",
            "packageScripts",
            "entryPoints",
            "readmePreview",
        ] {
            assert!(serialized.get(key).is_some(), "{key}");
        }
    }

    #[test]
    fn workspace_context_tolerates_a_bare_or_broken_repo() {
        let dir = TempDir::new("ctx-bare");
        let ctx = workspace_context(dir.path()).unwrap();
        assert_eq!(ctx.file_count, 0);
        assert_eq!((ctx.language, ctx.framework), (None, None));
        assert!(ctx.package_scripts.is_empty());
        assert!(ctx.entry_points.is_empty());
        assert!(ctx.readme_preview.is_none());

        // A package.json that does not parse still marks the stack, with no scripts.
        dir.file("package.json", "{ not json");
        let ctx = workspace_context(dir.path()).unwrap();
        assert_eq!(ctx.language.as_deref(), Some("javascript"));
        assert!(ctx.package_scripts.is_empty());
        // Valid JSON without a `scripts` object: none either.
        dir.file("package.json", r#"{"scripts":"nope"}"#);
        assert!(workspace_context(dir.path())
            .unwrap()
            .package_scripts
            .is_empty());

        // `src/main/java` counts as an entry point although it is a folder.
        fs::create_dir_all(dir.path().join("src/main/java")).unwrap();
        dir.file("main.go", "");
        let ctx = workspace_context(dir.path()).unwrap();
        assert_eq!(ctx.entry_points, ["main.go", "src/main/java"]);

        let file = dir.path().join("main.go");
        assert!(matches!(
            workspace_context(&file),
            Err(AppError::NotADirectory(p)) if p == file.display().to_string()
        ));
        assert!(matches!(
            workspace_context(&dir.path().join("gone")),
            Err(AppError::NotADirectory(_))
        ));
    }

    #[test]
    fn readme_preview_skips_headings_and_is_capped() {
        // Only headings and blank lines: nothing to show.
        let dir = TempDir::new("readme-empty");
        dir.file("README.md", "# Title\n\n## Another\n\n");
        assert_eq!(read_readme_preview(dir.path()), None);

        // No README at all.
        let dir = TempDir::new("readme-none");
        assert_eq!(read_readme_preview(dir.path()), None);

        // A long first paragraph is cut at 280 characters, not bytes.
        let dir = TempDir::new("readme-long");
        dir.file("README.md", &format!("# T\n{}\n", "ñ".repeat(400)));
        let preview = read_readme_preview(dir.path()).unwrap();
        assert_eq!(preview.chars().count(), 280);
        assert!(preview.chars().all(|c| c == 'ñ'));

        // The extension-less README is read too.
        let dir = TempDir::new("readme-plain");
        dir.file("README", "Plain text readme.\n");
        assert_eq!(
            read_readme_preview(dir.path()).as_deref(),
            Some("Plain text readme.")
        );
    }
}
