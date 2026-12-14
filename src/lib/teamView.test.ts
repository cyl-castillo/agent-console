import { describe, expect, it } from "vitest";
import type {
  ConnectorQuestion,
  ConnectorTask,
  ConnectorView,
  RoundtableActivity,
  RoundtableParticipant,
  RoundtableTurn,
} from "../types/domain";
import { buildEvents, buildTeam, taskLabel, taskStageLabel, type TeamInput } from "./teamView";

const roster: RoundtableParticipant[] = [
  { id: "p1", name: "Opus", engine: "claude", model: "opus", role: "", roles: ["organizer"] },
  { id: "p2", name: "Codex", engine: "codex", model: "medium", role: "", roles: ["implementer"] },
  { id: "p3", name: "Sonnet", model: "sonnet", role: "", roles: ["reviewer"] },
];

const task = (over: Partial<ConnectorTask>): ConnectorTask => ({
  id: "t1",
  jobId: "room-1",
  sender: "p1",
  recipient: "p2",
  requestKey: "k1",
  instructions: "Add the retry",
  kind: "task",
  stage: "queued",
  createdMs: 1,
  updatedMs: 1,
  ...over,
});

const question = (over: Partial<ConnectorQuestion>): ConnectorQuestion => ({
  id: "q1",
  jobId: "room-1",
  sender: "p3",
  body: "Keep the old flag?",
  options: [],
  status: "waiting",
  createdMs: 1,
  ...over,
});

const view = (over: Partial<ConnectorView>): ConnectorView => ({
  team: null,
  tasks: [],
  questions: [],
  reviews: [],
  pendingJobs: [],
  ...over,
});

const activity = (over: Partial<RoundtableActivity>): RoundtableActivity => ({
  id: "room-1",
  authorId: "p2",
  turn: 2,
  kind: "tool",
  label: "Edit",
  text: "src/retry.ts",
  ...over,
});

const turn = (over: Partial<RoundtableTurn>): RoundtableTurn => ({
  id: "room-1",
  authorId: "p1",
  authorName: "Opus",
  engine: "claude",
  model: "opus",
  text: "",
  turn: 1,
  isHuman: false,
  totalTokens: 0,
  costUsd: 0,
  kind: "kickoff",
  ...over,
});

const input = (over: Partial<TeamInput>): TeamInput => ({
  roster,
  connector: view({}),
  activities: [],
  turns: [],
  phase: "running",
  ...over,
});

describe("buildTeam", () => {
  it("puts the organizer apart and keeps the rest in roster order", () => {
    const team = buildTeam(input({}));
    expect(team.organizer?.id).toBe("p1");
    expect(team.agents.map((a) => a.id)).toEqual(["p2", "p3"]);
    expect(team.agents[1].engine).toBe("claude");
  });

  it("a room with no organizer is a flat team", () => {
    const flat = roster.map((p) => ({ ...p, roles: [] }));
    const team = buildTeam(input({ roster: flat }));
    expect(team.organizer).toBeNull();
    expect(team.agents).toHaveLength(3);
  });

  it("the agent with unclosed activity is working, and says what on", () => {
    const team = buildTeam(input({ activities: [activity({})], turns: [turn({})] }));
    const codex = team.agents[0];
    expect(codex.state).toBe("working");
    expect(codex.doing).toBe("Edit src/retry.ts");
    expect(team.working).toBe(1);
  });

  it("lists what the room refused an agent, once each, and keeps it after the turn", () => {
    const denied = (text: string, turnNo = 2) =>
      activity({ kind: "denied", label: "Bash", text, turn: turnNo });
    const team = buildTeam(
      input({
        activities: [denied("mv a.txt b.txt"), denied("mv a.txt b.txt"), denied("rm -rf build", 3)],
        turns: [turn({ authorId: "p2", turn: 2 }), turn({ authorId: "p2", turn: 3 })],
      }),
    );
    const codex = team.agents[0];
    expect(codex.denied).toEqual(["Bash mv a.txt b.txt", "Bash rm -rf build"]);
    expect(codex.state).not.toBe("working");
    expect(team.agents[1].denied).toEqual([]);
  });

  it("a refusal as the last thing an agent did is what its card says", () => {
    const team = buildTeam(
      input({ activities: [activity({ kind: "denied", label: "Bash", text: "mv a.txt b.txt" })] }),
    );
    expect(team.agents[0].doing).toBe("Not allowed: Bash mv a.txt b.txt");
  });

  it("activity of a closed turn does not make an agent working", () => {
    const team = buildTeam(
      input({
        activities: [activity({})],
        turns: [turn({ authorId: "p2", turn: 2, kind: "delegated" })],
      }),
    );
    expect(team.agents[0].state).toBe("idle");
    expect(team.agents[0].turns).toBe(1);
  });

  it("before any activity, the executing task names who is working", () => {
    const team = buildTeam(input({ connector: view({ tasks: [task({ stage: "executing" })] }) }));
    expect(team.agents[0].state).toBe("working");
    expect(team.agents[0].doing).toBe("Starting its turn");
    expect(team.organizer?.state).toBe("idle");
    expect(team.organizer?.doing).toBe("Waiting on 1 delegated task");
  });

  it("nobody is working unless the room is running", () => {
    const team = buildTeam(
      input({ phase: "paused", connector: view({ tasks: [task({ stage: "executing" })] }) }),
    );
    expect(team.working).toBe(0);
    expect(team.agents[0].doing).toBe("Task in progress");
  });

  it("a waiting question wins over everything else", () => {
    const team = buildTeam(
      input({
        activities: [activity({ authorId: "p3" })],
        connector: view({ questions: [question({})] }),
      }),
    );
    expect(team.agents[1].state).toBe("needs-you");
    expect(team.agents[1].doing).toBe("Keep the old flag?");
    expect(team.needsYou).toBe(1);
  });

  it("an answered question no longer needs you", () => {
    const team = buildTeam(
      input({ connector: view({ questions: [question({ status: "answered" })] }) }),
    );
    expect(team.needsYou).toBe(0);
  });

  it("a queued task shows on its recipient", () => {
    const team = buildTeam(input({ connector: view({ tasks: [task({})] }) }));
    expect(team.agents[0].state).toBe("idle");
    expect(team.agents[0].doing).toBe("Task queued");
    expect(team.agents[0].task?.id).toBe("t1");
  });

  it("a failed last task marks the agent failed with the engine's reason", () => {
    const failed = task({ stage: "delivered", outcome: "failed", error: "model unavailable" });
    const team = buildTeam(input({ connector: view({ tasks: [failed] }) }));
    expect(team.agents[0].state).toBe("failed");
    expect(team.agents[0].doing).toBe("Its task failed");
    expect(team.agents[0].failure).toBe("model unavailable");
    expect(team.failed).toBe(1);
  });

  it("closing the job does not turn a failed task into done", () => {
    const failed = task({ stage: "delivered", outcome: "failed", error: "not signed in" });
    const team = buildTeam(input({ phase: "done", connector: view({ tasks: [failed] }) }));
    expect(team.agents[0].state).toBe("failed");
    expect(team.agents[0].failure).toBe("not signed in");
    expect(team.organizer?.state).toBe("done");
    expect(taskLabel(failed)).toBe("failed");
  });

  it("a failure with no reason says so instead of staying empty", () => {
    const failed = task({ stage: "delivery_failed" });
    const team = buildTeam(input({ connector: view({ tasks: [failed] }) }));
    expect(team.agents[0].failure).toBe("No reason was recorded.");
    expect(team.agents[0].doing).toBe("Its result was not handed back");
  });

  it("the answer is the organizer's last word, and only once the job is closed", () => {
    const turns = [
      turn({ id: "a", text: "Plan" }),
      turn({ id: "b", authorId: "p2", text: "Patch" }),
      turn({ id: "c", text: " Summary of the job " }),
    ];
    expect(buildTeam(input({ turns })).answer).toBeNull();
    expect(buildTeam(input({ turns, phase: "stopped" })).answer).toBeNull();
    expect(buildTeam(input({ turns, phase: "done" })).answer).toBe("Summary of the job");
  });

  it("a closed or stopped room closes every agent", () => {
    expect(buildTeam(input({ phase: "done" })).agents.map((a) => a.state)).toEqual([
      "done",
      "done",
    ]);
    expect(buildTeam(input({ phase: "stopped" })).organizer?.state).toBe("stopped");
  });
});

describe("taskStageLabel", () => {
  it("names every stage in plain words", () => {
    expect(taskStageLabel("executing")).toBe("in progress");
    expect(taskStageLabel("delivery_failed")).toBe("delivery failed");
  });
});

describe("buildEvents", () => {
  it("is empty without a connector", () => {
    expect(buildEvents(null)).toEqual([]);
  });

  it("lists each delegation and how it ended, oldest first", () => {
    const events = buildEvents(
      view({
        tasks: [
          task({ id: "t2", createdMs: 30, updatedMs: 40, stage: "delivered", result: "Done" }),
          task({ id: "t1", createdMs: 10, updatedMs: 20, stage: "ready", outcome: "failed" }),
          task({ id: "t3", createdMs: 50, updatedMs: 50 }),
        ],
      }),
    );
    expect(events.map((e) => `${e.id}:${e.kind}`)).toEqual([
      "t1-sent:delegated",
      "t1-end:failed",
      "t2-sent:delegated",
      "t2-end:result",
      "t3-sent:delegated",
    ]);
    expect(events[1]).toMatchObject({ from: "p2", to: "p1", text: "No reason was recorded." });
  });

  it("includes questions with your answer, and reviews", () => {
    const events = buildEvents(
      view({
        questions: [
          question({
            createdMs: 5,
            status: "answered",
            answer: { body: "Keep it", answeredMs: 9, delivered: true },
          }),
        ],
        reviews: [
          {
            id: "r1",
            jobId: "room-1",
            participant: "p3",
            revision: "initial",
            verdict: "changes",
            body: "Missing test",
            createdMs: 7,
          },
        ],
      }),
    );
    expect(events.map((e) => e.label)).toEqual(["asked you", "review · changes", "you answered"]);
    expect(events[2].from).toBe("human");
  });
});
