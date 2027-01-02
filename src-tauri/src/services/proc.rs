//! Spawning child processes WITHOUT a flashing console window on Windows.
//!
//! A GUI app that shells out to `git`/`gh` via `Command::new(...)` makes
//! Windows pop a console window for each child process — it flashes briefly
//! over whatever the user is doing (Teams, a browser, anything). When a
//! service polls git on a refresh, several of those windows blink in quick
//! succession. Routing every spawn through `command()` applies
//! `CREATE_NO_WINDOW` so the window never appears. On non-Windows platforms
//! this is a plain `Command::new`.
//!
//! `claude_cli::command()` keeps its own copy of this flag because it also
//! configures stdio; everything else should go through here.

use std::ffi::OsStr;
use std::process::Command;

/// How far up a process tree we are willing to walk. A CLI launched from a PTY
/// shell sits one or two levels down (`shell → claude`, or `shell → wrapper →
/// claude`); the bound is a cycle/runaway guard, not a real limit.
pub const MAX_ANCESTOR_DEPTH: usize = 16;

/// Parent pid of `pid`, or `None` when we can't tell (process gone, platform
/// without a cheap way to ask). Callers must treat `None` as "unknown", never
/// as "no parent" — an unknown chain means we decline to bind, not that we
/// bind to the wrong thing.
pub fn parent_of(pid: u32) -> Option<u32> {
    #[cfg(target_os = "linux")]
    {
        // /proc/<pid>/stat is one line: `pid (comm) state ppid ...`. `comm` can
        // contain spaces and parentheses, so split after the LAST ')'.
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        let after = &stat[stat.rfind(')')? + 1..];
        after.split_whitespace().nth(1)?.parse().ok()
    }
    #[cfg(all(unix, not(target_os = "linux")))]
    {
        // macOS and friends: ask ps for just the ppid column.
        let out = command("ps")
            .args(["-o", "ppid=", "-p", &pid.to_string()])
            .output()
            .ok()?;
        String::from_utf8_lossy(&out.stdout).trim().parse().ok()
    }
    // Windows has no equally cheap probe, and every caller degrades to "no
    // match" rather than guessing, so we simply never claim a parent there.
    #[cfg(not(unix))]
    {
        let _ = pid;
        None
    }
}

/// Walk up from `pid` and report whether `ancestor` is on the chain (a process
/// counts as its own ancestor). Stops at the depth bound, at pid 0/1, and on
/// any repeated pid, so a broken or racing process table can't loop forever.
pub fn descends_from(pid: u32, ancestor: u32, parent_of: &dyn Fn(u32) -> Option<u32>) -> bool {
    let mut current = pid;
    let mut seen = Vec::with_capacity(MAX_ANCESTOR_DEPTH);
    for _ in 0..MAX_ANCESTOR_DEPTH {
        if current == ancestor {
            return true;
        }
        if current <= 1 || seen.contains(&current) {
            return false;
        }
        seen.push(current);
        match parent_of(current) {
            Some(parent) => current = parent,
            None => return false,
        }
    }
    false
}

/// `Command::new(program)` that never flashes a console window on Windows.
///
/// For `git` it also turns `core.fsmonitor` off for the call. That key is
/// read from the repository's own `.git/config` and names a program git runs
/// whenever it refreshes the index, which `git status` does the moment a
/// project opens, before anyone was asked to trust the folder. It is a
/// speed-up only, so every git call the console makes goes without it.
pub fn command<S: AsRef<OsStr>>(program: S) -> Command {
    let is_git = program.as_ref() == OsStr::new("git");
    let mut cmd = Command::new(program);
    if is_git {
        cmd.args(["-c", "core.fsmonitor=false"]);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::collections::HashMap;

    /// A fake process table: child pid -> parent pid.
    fn table(pairs: &[(u32, u32)]) -> impl Fn(u32) -> Option<u32> {
        let map: HashMap<u32, u32> = pairs.iter().copied().collect();
        move |pid| map.get(&pid).copied()
    }

    #[test]
    fn a_process_is_its_own_ancestor() {
        let asked = Cell::new(0);
        let parent_of = |_: u32| {
            asked.set(asked.get() + 1);
            None
        };
        assert!(descends_from(4242, 4242, &parent_of));
        assert_eq!(asked.get(), 0, "no lookup is needed for the pid itself");
    }

    #[test]
    fn finds_an_ancestor_some_levels_up() {
        // shell(100) -> wrapper(200) -> claude(300)
        let parent_of = table(&[(300, 200), (200, 100), (100, 1)]);
        assert!(descends_from(300, 200, &parent_of));
        assert!(descends_from(300, 100, &parent_of));
        assert!(
            !descends_from(100, 300, &parent_of),
            "a parent does not descend from its child"
        );
        assert!(
            !descends_from(300, 999, &parent_of),
            "an unrelated pid is not an ancestor"
        );
    }

    #[test]
    fn an_unknown_parent_is_no_match() {
        // 300's parent is known, 200's is not: the chain is unknown, not a match.
        let parent_of = table(&[(300, 200)]);
        assert!(!descends_from(300, 100, &parent_of));
    }

    #[test]
    fn stops_at_init_and_pid_zero() {
        let asked = Cell::new(0);
        let parent_of = |_: u32| {
            asked.set(asked.get() + 1);
            Some(7)
        };
        assert!(!descends_from(1, 7, &parent_of));
        assert!(!descends_from(0, 7, &parent_of));
        assert_eq!(
            asked.get(),
            0,
            "the walk never asks for the parent of pid 0 or 1"
        );
        // ...but init itself can be the ancestor that was asked for.
        assert!(descends_from(300, 1, &table(&[(300, 1)])));
    }

    #[test]
    fn a_cycle_in_the_table_ends_the_walk() {
        let asked = Cell::new(0);
        let parent_of = |pid: u32| {
            asked.set(asked.get() + 1);
            Some(if pid == 300 { 200 } else { 300 })
        };
        assert!(!descends_from(300, 100, &parent_of));
        assert_eq!(asked.get(), 2, "stops the first time a pid repeats");
    }

    #[test]
    fn the_walk_is_bounded_by_depth() {
        // An endless chain 1000 -> 1001 -> 1002 -> ...
        let parent_of = |pid: u32| Some(pid + 1);
        let start = 1000;
        let last_reached = start + MAX_ANCESTOR_DEPTH as u32 - 1;
        assert!(descends_from(start, last_reached, &parent_of));
        assert!(!descends_from(start, last_reached + 1, &parent_of));
    }

    #[cfg(unix)]
    #[test]
    fn parent_of_reports_the_parent_of_a_live_child() {
        let mut child = command("sleep").arg("30").spawn().expect("spawn sleep");
        let parent = parent_of(child.id());
        let descends = descends_from(child.id(), std::process::id(), &parent_of);
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(parent, Some(std::process::id()));
        assert!(descends, "a child we spawned descends from this process");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn parent_of_is_unknown_for_a_pid_that_does_not_exist() {
        // Above the kernel's hard pid ceiling (2^22), so it can never be live.
        assert_eq!(parent_of(u32::MAX), None);
    }

    #[test]
    fn git_runs_with_fsmonitor_off_and_other_programs_get_no_extra_args() {
        let git = command("git");
        let args: Vec<_> = git.get_args().collect();
        assert_eq!(args, [OsStr::new("-c"), OsStr::new("core.fsmonitor=false")]);

        let gh = command("gh");
        assert_eq!(gh.get_program(), OsStr::new("gh"));
        assert_eq!(gh.get_args().count(), 0);
    }
}
