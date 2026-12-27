import "./App.css";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import { useTimer } from "./hooks/useCountdown";
import { formatDuration, formatHistoryDuration } from "./lib/time";
import { playCompletionAlarm } from "./lib/alarm";
import { GlassCard } from "./components/GlassCard";
import { WheelPicker } from "./components/WheelPicker";
import { PresetManager } from "./components/PresetManager";
import { AppNavigation } from "./components/AppNavigation";
import { TaskSelector } from "./components/TaskSelector";
import { TaskView } from "./components/TaskView";
import { loadTasks, saveTasks } from "./lib/tasks";
import {
  createSession,
  createSessionId,
  loadHistory,
  saveHistory,
} from "./lib/history";
import type {
  AppView,
  SessionRecord,
  Task,
  TaskGoal,
  TimerMode,
} from "./types";

const RING_RADIUS = 80;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const WINDOW_STATE_KEY = "clockwork-window-state";
const MIN_WINDOW_WIDTH = 456;
const MIN_WINDOW_HEIGHT = 640;
const showSidebar = import.meta.env.VITE_SHOW_SIDEBAR !== "false";
const showTaskSelector = import.meta.env.VITE_SHOW_TASK_SELECTOR !== "false";

const recordTotalMs = (entry: SessionRecord) =>
  entry.totalMs ?? entry.durationMs;
const recordCompensatedMs = (entry: SessionRecord) =>
  entry.compensatedMs ?? entry.distractedMs ?? 0;
const recordActiveMs = (entry: SessionRecord) => entry.activeMs ?? 0;
const recordFocusedMs = (entry: SessionRecord) => entry.focusedMs ?? 0;
const sessionDate = (entry: SessionRecord) =>
  new Date(entry.startedAt ?? entry.completedAt).toDateString();

const dayStart = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());
const goalPeriod = (goal: TaskGoal, now: Date) => {
  const start = dayStart(new Date(`${goal.startDate}T00:00:00`));
  const lengthDays =
    goal.duration === "daily"
      ? 1
      : goal.duration === "weekly"
        ? 7
        : (goal.customDays ?? 1);
  const elapsedDays = Math.floor(
    (dayStart(now).getTime() - start.getTime()) / 86_400_000,
  );
  if (goal.type === "once" && elapsedDays >= lengthDays) return null;
  const offset =
    goal.type === "repeating"
      ? Math.max(0, Math.floor(elapsedDays / lengthDays)) * lengthDays
      : 0;
  const periodStart = new Date(start.getTime() + offset * 86_400_000);
  const periodEnd = new Date(periodStart.getTime() + lengthDays * 86_400_000);
  return { start: periodStart, end: periodEnd, lengthDays };
};

function App() {
  const appWindow = getCurrentWindow();
  /*useEffect(() => {
    console.log("WINDOW LABEL:", appWindow.label);

    appWindow
      .isDecorated()
      .then((decorated) => console.log("IS DECORATED:", decorated));

    appWindow
      .isResizable()
      .then((resizable) => console.log("IS RESIZABLE:", resizable));
  }, []);*/

  const minimizeWindow = () => appWindow.minimize();
  const maximizeWindow = () => appWindow.toggleMaximize();
  const finalizeSessionRef = useRef<(() => void) | null>(null);
  const closeWindow = () => appWindow.close();

  useEffect(
    () => {
      let unlistenResize: (() => void) | undefined;
      let unlistenMove: (() => void) | undefined;

      const restoreWindowState = async () => {
        const stored = localStorage.getItem(WINDOW_STATE_KEY);
        if (stored) {
          try {
            const state = JSON.parse(stored) as {
              size?: { width: number; height: number };
              position?: { x: number; y: number };
            };
            if (state.size) {
              await appWindow.setSize(
                new PhysicalSize(
                  Math.max(MIN_WINDOW_WIDTH, state.size.width),
                  Math.max(MIN_WINDOW_HEIGHT, state.size.height),
                ),
              );
            }
            if (state.position) {
              await appWindow.setPosition(
                new PhysicalPosition(state.position.x, state.position.y),
              );
            }
          } catch {
            localStorage.removeItem(WINDOW_STATE_KEY);
          }
        }

        const saveWindowState = async () => {
          const size = await appWindow.innerSize();
          const position = await appWindow.outerPosition();
          localStorage.setItem(
            WINDOW_STATE_KEY,
            JSON.stringify({ size, position }),
          );
        };

        unlistenResize = await appWindow.onResized(saveWindowState);
        unlistenMove = await appWindow.onMoved(saveWindowState);
      };

      void restoreWindowState().catch((error) => {
        console.error("Unable to restore window state.", error);
      });
      return () => {
        unlistenResize?.();
        unlistenMove?.();
      };
    },
    [
      /*appWindow*/
    ],
  );

  const {
    mode,
    status,
    remainingMs,
    durationMs,
    elapsedMs,
    activeElapsedMs,
    startedAtMs,
    endedAtMs,
    start,
    pause,
    resume,
    reset,
    adjust,
    updateGoal,
    load,
    setMode,
    getCurrentActiveElapsedMs,
  } = useTimer();

  const [activeView, setActiveView] = useState<AppView>("timer");
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);
  const [tasks, setTasks] = useState<Task[]>(() => loadTasks());
  const [history, setHistory] = useState<SessionRecord[]>(() => loadHistory());
  const [selectedTaskId, setSelectedTaskId] = useState("");
  const [taskDismissSignal, setTaskDismissSignal] = useState(0);
  const [selection, setSelection] = useState<"20s" | "2m" | "custom">("20s");
  const [customMinutes, setCustomMinutes] = useState(1);
  const [customSeconds, setCustomSeconds] = useState(0);
  const [isGoalPanelOpen, setIsGoalPanelOpen] = useState(false);
  const [goalMinutes, setGoalMinutes] = useState(0);
  const [goalSeconds, setGoalSeconds] = useState(0);
  const [goalHours, setGoalHours] = useState(0);
  const [adjustmentRevision, setAdjustmentRevision] = useState(0);
  const [editingHistoryId, setEditingHistoryId] = useState<string | null>(null);
  const [editingHistoryName, setEditingHistoryName] = useState("");
  const [deletingHistoryId, setDeletingHistoryId] = useState<string | null>(
    null,
  );
  const [isHistoryOpen, setIsHistoryOpen] = useState(true);
  const [collapsedHistoryDays, setCollapsedHistoryDays] = useState<Set<string>>(
    () =>
      new Set(
        history
          .filter((entry) => sessionDate(entry) !== new Date().toDateString())
          .map(sessionDate),
      ),
  );
  const sessionRef = useRef<{
    id: string;
    taskId: string;
    taskName: string;
    mode: TimerMode;
    goalMs?: number;
    adjustmentTotalMs: number;
  } | null>(null);

  useEffect(() => {
    saveTasks(tasks);
  }, [tasks]);

  useEffect(() => {
    saveHistory(history);
  }, [history]);

  const previousStatusRef = useRef(status);
  useEffect(() => {
    const session = sessionRef.current;
    const startedAt = startedAtMs;
    if (
      session &&
      startedAt !== null &&
      activeElapsedMs > (session.mode === "no-target" ? 0 : 1000)
    ) {
      const endedAt =
        status === "finished" ? (endedAtMs ?? Date.now()) : Date.now();
      const totalMs = Math.max(0, endedAt - startedAt);
      const record = createSession(
        session.taskId,
        session.taskName,
        totalMs,
        session.mode,
        {
          id: session.id,
          totalMs,
          ...(session.mode === "no-target"
            ? { goalLabel: "free session" }
            : { goalMs: session.goalMs }),
          activeMs: Math.max(0, activeElapsedMs),
          compensatedMs:
            session.mode === "countdown"
              ? Math.max(0, session.adjustmentTotalMs)
              : Math.max(0, -session.adjustmentTotalMs),
          distractedMs:
            session.mode === "countdown"
              ? Math.max(0, session.adjustmentTotalMs)
              : Math.max(0, -session.adjustmentTotalMs),
          focusedMs:
            session.mode === "no-target" ? activeElapsedMs : session.goalMs,
          startedAt: new Date(startedAt).toISOString(),
          endedAt: new Date(endedAt).toISOString(),
          isLive: status !== "finished",
        },
      );
      setHistory((previous) => {
        const existingIndex = previous.findIndex(
          (entry) => entry.id === session.id,
        );
        if (existingIndex === -1) return [record, ...previous];
        const next = [...previous];
        next[existingIndex] = record;
        return next;
      });
    }
    if (status === "finished" && previousStatusRef.current !== "finished") {
      sessionRef.current = null;
    }
    previousStatusRef.current = status;
  }, [
    activeElapsedMs,
    adjustmentRevision,
    durationMs,
    endedAtMs,
    startedAtMs,
    status,
  ]);

  const today = new Date().toDateString();
  const todayHistory = history.filter((entry) => sessionDate(entry) === today);
  const todayTotalMs = todayHistory.reduce(
    (total, entry) => total + recordFocusedMs(entry),
    0,
  );
  const taskStatistics = useMemo(() => {
    const now = new Date();
    const sessionsByTask = new Map<string, SessionRecord[]>();
    for (const entry of history) {
      const list = sessionsByTask.get(entry.taskId) ?? [];
      list.push(entry);
      sessionsByTask.set(entry.taskId, list);
    }
    return tasks
      .map((task) => {
        const period = task.goal
          ? goalPeriod(task.goal, now)
          : {
              start: dayStart(now),
              end: new Date(dayStart(now).getTime() + 86_400_000),
              lengthDays: 1,
            };
        if (!period) return null;
        const entries = (sessionsByTask.get(task.id) ?? []).filter((entry) => {
          const at = new Date(entry.startedAt ?? entry.completedAt);
          return at >= period.start && at < period.end;
        });
        if (!task.goal && entries.length === 0) return null;
        const focusedMs = entries.reduce(
          (total, entry) => total + recordFocusedMs(entry),
          0,
        );
        return {
          task,
          focusedMs,
          sessions: entries.length,
          percentage: task.goal
            ? Math.min(100, (focusedMs / task.goal.amountMs) * 100)
            : null,
          period,
        };
      })
      .filter((value): value is NonNullable<typeof value> => value !== null)
      .sort((left, right) => right.focusedMs - left.focusedMs);
  }, [history, tasks, today]);
  const groupedHistory = useMemo(() => {
    const groups: Array<{ date: string; entries: SessionRecord[] }> = [];
    const groupsByDate = new Map<
      string,
      { date: string; entries: SessionRecord[] }
    >();
    for (const entry of history.slice(0, 20)) {
      const date = sessionDate(entry);
      const current = groupsByDate.get(date);
      if (current) {
        current.entries.push(entry);
      } else {
        const group = { date, entries: [entry] };
        groupsByDate.set(date, group);
        groups.push(group);
      }
    }
    return groups;
  }, [history]);
  useEffect(() => {
    if (tasks.length === 0) {
      setSelectedTaskId("");
      return;
    }

    const nextTask =
      tasks.find((task) => task.id === selectedTaskId && !task.archived) ??
      tasks.find((task) => !task.archived) ??
      tasks[0];

    if (!nextTask || nextTask.id !== selectedTaskId) {
      setSelectedTaskId(nextTask.id);
    }
  }, [selectedTaskId, tasks]);

  const handleAddTask = (
    name: string,
    goal?: Task["goal"],
    presetTimeMs?: number,
  ) => {
    const trimmed = name.trim();
    if (!trimmed) return;

    const nextTask: Task = {
      id:
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `task_${Date.now().toString(36)}`,
      name: trimmed,
      ...(goal ? { goal } : {}),
      ...(presetTimeMs ? { presetTimeMs } : {}),
      archived: false,
      createdAt: new Date().toISOString(),
    };

    setTasks((previous) => [nextTask, ...previous]);
    setSelectedTaskId(nextTask.id);
  };

  const handleSelectTask = (taskId: string) => {
    setSelectedTaskId(taskId);
    if (status === "idle") {
      const presetTimeMs = tasks.find(
        (task) => task.id === taskId,
      )?.presetTimeMs;
      if (presetTimeMs) load(presetTimeMs);
    }
  };

  const handleUpdateTask = (
    taskId: string,
    changes: Partial<Pick<Task, "name" | "goal" | "presetTimeMs" | "archived">>,
  ) => {
    const previousTask = tasks.find((task) => task.id === taskId);
    setTasks((previous) =>
      previous.map((task) =>
        task.id === taskId ? { ...task, ...changes } : task,
      ),
    );
    if (changes.name && changes.name !== previousTask?.name) {
      setHistory((previous) =>
        previous.map((entry) =>
          entry.taskId === taskId
            ? { ...entry, taskName: changes.name! }
            : entry,
        ),
      );
      if (sessionRef.current?.taskId === taskId) {
        sessionRef.current.taskName = changes.name;
      }
    }
  };

  const handleDeleteTask = (taskId: string) => {
    setTasks((previous) => previous.filter((task) => task.id !== taskId));
  };

  const handleReorderTasks = (taskIds: string[]) => {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    setTasks(
      taskIds.flatMap((id) => {
        const task = byId.get(id);
        return task ? [task] : [];
      }),
    );
  };

  const startHistoryEdit = (entry: SessionRecord) => {
    setEditingHistoryId(entry.id);
    setEditingHistoryName(entry.taskName);
  };

  const saveHistoryEdit = (entryId: string) => {
    const taskName = editingHistoryName.trim();
    if (!taskName) return;
    setHistory((previous) =>
      previous.map((entry) =>
        entry.id === entryId ? { ...entry, taskName } : entry,
      ),
    );
    setEditingHistoryId(null);
    setEditingHistoryName("");
  };

  const deleteHistoryEntry = (entry: SessionRecord) => {
    setHistory((previous) =>
      previous.filter((candidate) => candidate.id !== entry.id),
    );
    setDeletingHistoryId(null);
    if (editingHistoryId === entry.id) {
      setEditingHistoryId(null);
      setEditingHistoryName("");
    }
  };

  const customAmountMs = customMinutes * 60_000 + customSeconds * 1000;
  const adjustmentMs =
    selection === "20s"
      ? 20_000
      : selection === "2m"
        ? 120_000
        : customAmountMs;

  const handleAdjust = (direction: 1 | -1) => {
    const deltaMs = direction * adjustmentMs;
    if (mode !== "countdown" && status === "idle") {
      load(Math.min(Math.max(0, durationMs + deltaMs), 24 * 60 * 60 * 1000));
      return;
    }
    adjust(deltaMs);
    if (sessionRef.current && (status === "running" || status === "paused")) {
      sessionRef.current.adjustmentTotalMs += deltaMs;
      setAdjustmentRevision((revision) => revision + 1);
    }
  };

  const handleStartPauseResume = () => {
    if (status === "idle" || status === "finished") {
      const task = tasks.find((candidate) => candidate.id === selectedTaskId);
      sessionRef.current = {
        id: createSessionId(),
        taskId: selectedTaskId,
        taskName: task?.name ?? "Unassigned",
        mode,
        ...(mode === "no-target" ? {} : { goalMs: durationMs }),
        adjustmentTotalMs: 0,
      };
      start();
    } else if (status === "running") pause();
    else resume();
  };

  const finalizeSession = () => {
    const session = sessionRef.current;
    const currentActiveElapsedMs = getCurrentActiveElapsedMs();
    if (
      !session ||
      startedAtMs === null ||
      currentActiveElapsedMs <= (session.mode === "no-target" ? 0 : 1000)
    ) {
      return;
    }
    const endedAt = Date.now();
    const totalMs = Math.max(0, endedAt - startedAtMs);
    const record = createSession(
      session.taskId,
      session.taskName,
      totalMs,
      session.mode,
      {
        id: session.id,
        totalMs,
        ...(session.mode === "no-target"
          ? { goalLabel: "free session" }
          : { goalMs: session.goalMs }),
        activeMs: currentActiveElapsedMs,
        compensatedMs:
          session.mode === "countdown"
            ? Math.max(0, session.adjustmentTotalMs)
            : Math.max(0, -session.adjustmentTotalMs),
        distractedMs:
          session.mode === "countdown"
            ? Math.max(0, session.adjustmentTotalMs)
            : Math.max(0, -session.adjustmentTotalMs),
        focusedMs:
          session.mode === "no-target" ? currentActiveElapsedMs : session.goalMs,
        startedAt: new Date(startedAtMs).toISOString(),
        endedAt: new Date(endedAt).toISOString(),
        isLive: false,
      },
    );
    const updatedHistory = history.some((entry) => entry.id === session.id)
      ? history.map((entry) => (entry.id === session.id ? record : entry))
      : [record, ...history];
    saveHistory(updatedHistory);
    setHistory(updatedHistory);
    sessionRef.current = null;
  };
  finalizeSessionRef.current = finalizeSession;

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let mounted = true;
    void appWindow
      .onCloseRequested(() => finalizeSessionRef.current?.())
      .then((cleanup) => {
        if (mounted) unlisten = cleanup;
        else cleanup();
      })
      .catch((error) => {
        console.error("Unable to finalize the active session on close.", error);
      });
    return () => {
      mounted = false;
      unlisten?.();
    };
  }, []);

  const primaryLabel =
    status === "running" ? "Pause" : status === "paused" ? "Resume" : "Start";

  const displayMs = mode === "countdown" ? remainingMs : elapsedMs;
  const goalMs = sessionRef.current?.goalMs ?? durationMs;
  const handleReset = () => {
    finalizeSession();
    reset();
  };
  const openGoalPanel = () => {
    if (mode === "no-target") return;
    setGoalHours(Math.floor(durationMs / 3_600_000));
    setGoalMinutes(Math.floor((durationMs % 3_600_000) / 60_000));
    setGoalSeconds(Math.floor((durationMs % 60_000) / 1000));
    setIsGoalPanelOpen(true);
  };
  const applyGoal = () => {
    const nextGoalMs = Math.min(
      Math.max(
        0,
        goalHours * 3_600_000 + goalMinutes * 60_000 + goalSeconds * 1000,
      ),
      24 * 60 * 60 * 1000,
    );
    if (status === "running" || status === "paused") {
      updateGoal(nextGoalMs);
      if (sessionRef.current) {
        sessionRef.current.goalMs = nextGoalMs;
      }
    } else {
      load(nextGoalMs);
    }
    setIsGoalPanelOpen(false);
    setTaskDismissSignal((value) => value + 1);
  };
  const ringProgress =
    mode === "countdown"
      ? durationMs > 0
        ? Math.min(1, Math.max(0, 1 - remainingMs / durationMs))
        : 0
      : mode === "no-target"
        ? 0
        : durationMs > 0
          ? Math.min(1, Math.max(0, 1 - elapsedMs / durationMs))
          : 1;

  const handleModeChange = (nextMode: TimerMode) => {
    if (status === "running") return;
    setMode(nextMode);
    if (nextMode === "no-target") setIsGoalPanelOpen(false);
  };

  const alarmPlayedAtRef = useRef(0);
  useEffect(() => {
    if (status !== "finished") return;
    const now = Date.now();
    if (now - alarmPlayedAtRef.current < 10_000) return;
    alarmPlayedAtRef.current = now;
    playCompletionAlarm();
  }, [status]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          target.closest("input, textarea, select, button, .wheel-rows"))
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        if (!e.repeat) handleStartPauseResume();
      } else if (e.key === "r" || e.key === "R") {
        if (!e.repeat && status !== "idle") handleReset();
      } else if (e.key === "Escape") {
        setIsGoalPanelOpen(false);
        setTaskDismissSignal((value) => value + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <main className="app">
      <header className="app-header" data-tauri-drag-region>
        <div className="titlebar-drag-region">
          <svg className="titlebar-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M12 8V12L14.5 14.5"
              stroke="#96c2ffcc"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M7 3.33782C8.47087 2.48697 10.1786 2 12 2C17.5228 2 22 6.47715 22 12C22 17.5228 17.5228 22 12 22C6.47715 22 2 17.5228 2 12C2 10.1786 2.48697 8.47087 3.33782 7"
              stroke="#96c2ffcc"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <span className="titlebar-title">Clockwork</span>
        </div>

        <div className="titlebar-controls">
          <button
            className="titlebar-button"
            onClick={minimizeWindow}
            aria-label="Minimize"
          >
            <svg viewBox="0 0 10 10" aria-hidden="true">
              <path d="M1 5h8" />
            </svg>
          </button>

          <button
            className="titlebar-button"
            onClick={maximizeWindow}
            aria-label="Maximize"
          >
            <svg viewBox="0 0 10 10" aria-hidden="true">
              <rect x="1.5" y="1.5" width="7" height="7" />
            </svg>
          </button>

          <button
            className="titlebar-button close"
            onClick={closeWindow}
            aria-label="Close"
          >
            <svg viewBox="0 0 10 10" aria-hidden="true">
              <path d="M1.5 1.5 8.5 8.5M8.5 1.5 1.5 8.5" />
            </svg>
          </button>
        </div>
      </header>

      <div className="app-shell">
        {showSidebar && (
          <aside
            className={
              isSidebarExpanded ? "sidebar expanded" : "sidebar collapsed"
            }
          >
            <div className="sidebar-brand">
              <button
                type="button"
                className="brand-mark"
                onClick={() => {
                  setIsGoalPanelOpen(false);
                  setIsSidebarExpanded((expanded) => !expanded);
                }}
                aria-label={
                  isSidebarExpanded ? "Collapse sidebar" : "Expand sidebar"
                }
                aria-expanded={isSidebarExpanded}
              >
                {isSidebarExpanded ? (
                  ""
                ) : (
                  <svg
                    className="sidebar-toggle-icon"
                    viewBox="0 0 20 20"
                    aria-hidden="true"
                  >
                    <path d="M3 5h14M3 10h14M3 15h14" />
                  </svg>
                )}
              </button>
              <div>
                <div className="brand-name">Clockwork</div>
                <div className="brand-subtitle">Focus</div>
              </div>
            </div>

            <AppNavigation
              activeView={activeView}
              onChange={(view) => {
                setIsGoalPanelOpen(false);
                setActiveView(view);
              }}
            />

            <div className="sidebar-summary">
              <div className="summary-label">Today</div>
              <div className="summary-value">
                {formatHistoryDuration(todayTotalMs)}
              </div>
              <div className="summary-meta">
                {todayHistory.length} session
                {todayHistory.length === 1 ? "" : "s"}
              </div>
            </div>

            <div className="sidebar-footer">
              <div className="footer-label">Focus streak</div>
              <div className="footer-value">
                {
                  new Set(
                    history.map((entry) => entry.completedAt.slice(0, 10)),
                  ).size
                }{" "}
                days
              </div>
            </div>
          </aside>
        )}

        <div className="workspace">
          {activeView === "timer" && (
            <div className="screen timer-screen" key="timer">
              <header className="screen-header">
                <div>
                  <p className="eyebrow">Focus session</p>
                  <h1>Timer</h1>
                </div>
              </header>

              <GlassCard as="div" className="timer-stage">
                <div className="timer-display-wrap">
                  <div
                    className={
                      status === "running"
                        ? "timer-display running"
                        : status === "finished"
                          ? "timer-display finished"
                          : "timer-display"
                    }
                    onClick={mode === "no-target" ? undefined : openGoalPanel}
                    onKeyDown={(event) => {
                      if (mode === "no-target") return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        openGoalPanel();
                      }
                    }}
                    role={mode === "no-target" ? undefined : "button"}
                    tabIndex={mode === "no-target" ? undefined : 0}
                    aria-label={
                      mode === "no-target" ? undefined : "Set time goal"
                    }
                  >
                    <svg
                      className={
                        mode === "no-target"
                          ? "timer-ring timer-ring-hidden"
                          : "timer-ring"
                      }
                      viewBox="0 0 180 180"
                      aria-hidden="true"
                    >
                      <circle
                        className="timer-ring-track"
                        cx="90"
                        cy="90"
                        r={RING_RADIUS}
                      />
                      <circle
                        className="timer-ring-progress"
                        cx="90"
                        cy="90"
                        r={RING_RADIUS}
                        strokeDasharray={RING_CIRCUMFERENCE}
                        strokeDashoffset={RING_CIRCUMFERENCE * ringProgress}
                      />
                    </svg>
                    <span className="timer-time">{formatDuration(displayMs)}</span>
                    {mode !== "no-target" && (
                      <span className="timer-goal">
                        Goal {formatDuration(goalMs)}
                      </span>
                    )}
                  </div>

                  {isGoalPanelOpen && (
                    <div
                      className="goal-panel-backdrop"
                      onClick={() => setIsGoalPanelOpen(false)}
                    >
                      <GlassCard
                        as="section"
                        className="goal-panel"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="goal-panel-title"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <div className="goal-panel-header">
                          <div>
                            <span className="field-label">Session setup</span>
                            <h2 id="goal-panel-title">Set time goal</h2>
                          </div>
                          <button
                            type="button"
                            className="goal-panel-close"
                            onClick={() => setIsGoalPanelOpen(false)}
                            aria-label="Close goal panel"
                          >
                            ×
                          </button>
                        </div>
                        <WheelPicker
                          hours={goalHours}
                          minutes={goalMinutes}
                          seconds={goalSeconds}
                          onHoursChange={setGoalHours}
                          onMinutesChange={setGoalMinutes}
                          onSecondsChange={setGoalSeconds}
                        />
                        <div className="goal-panel-actions">
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => setIsGoalPanelOpen(false)}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={applyGoal}
                          >
                            Apply goal
                          </button>
                        </div>
                      </GlassCard>
                    </div>
                  )}

                  <div className="timer-metadata">
                    <div className="metadata-item timer-metadata-mode">
                      <span className="field-label">Mode</span>
                      <div
                        className="mode-toggle"
                        role="tablist"
                        aria-label="Timer mode"
                      >
                        <button
                          type="button"
                          className={
                            mode === "countdown"
                              ? "mode-toggle-btn active"
                              : "mode-toggle-btn"
                          }
                          onClick={() => handleModeChange("countdown")}
                          aria-pressed={mode === "countdown"}
                          disabled={status === "running"}
                        >
                          Timer
                        </button>
                        <button
                          type="button"
                          className={
                            mode === "no-target"
                              ? "mode-toggle-btn active"
                              : "mode-toggle-btn"
                          }
                          onClick={() => handleModeChange("no-target")}
                          aria-pressed={mode === "no-target"}
                          disabled={status === "running"}
                        >
                          No Target
                        </button>
                        <button
                          type="button"
                          className={
                            mode === "counter"
                              ? "mode-toggle-btn active"
                              : "mode-toggle-btn"
                          }
                          onClick={() => handleModeChange("counter")}
                          aria-pressed={mode === "counter"}
                          disabled={status === "running"}
                        >
                          Counter
                        </button>
                      </div>
                    </div>
                    {showTaskSelector && (
                      <TaskSelector
                        tasks={tasks}
                        selectedTaskId={selectedTaskId}
                        onSelectTask={handleSelectTask}
                        className="metadata-item timer-metadata-task"
                      />
                    )}
                    <div className="metadata-item timer-metadata-active">
                      <span className="meta-label">Active time</span>
                      <span className="meta-value">
                        {formatDuration(activeElapsedMs)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="session-controls">
                  <button
                    className="btn btn-secondary"
                    onClick={handleReset}
                    disabled={status === "idle"}
                  >
                    Reset
                  </button>
                  <button
                    className={
                      status === "running"
                        ? "btn btn-primary running"
                        : "btn btn-primary"
                    }
                    onClick={handleStartPauseResume}
                  >
                    {primaryLabel}
                  </button>
                </div>
              </GlassCard>

              <GlassCard as="section" className="controls-card">
                <div className="adjust-row">
                  <div
                    className="segment"
                    role="radiogroup"
                    aria-label="Adjustment amount"
                  >
                    <button
                      className={
                        selection === "20s"
                          ? "segment-btn selected"
                          : "segment-btn"
                      }
                      onClick={() => setSelection("20s")}
                    >
                      20 s
                    </button>
                    <button
                      className={
                        selection === "2m"
                          ? "segment-btn selected"
                          : "segment-btn"
                      }
                      onClick={() => setSelection("2m")}
                    >
                      2 min
                    </button>
                    <button
                      className={
                        selection === "custom"
                          ? "segment-btn selected"
                          : "segment-btn"
                      }
                      onClick={() => setSelection("custom")}
                    >
                      Custom
                    </button>
                  </div>

                  <div className="adjust-buttons">
                    <button
                      className="btn-adjust"
                      onClick={() => handleAdjust(-1)}
                      aria-label="Subtract time"
                    >
                      −
                    </button>
                    <button
                      className="btn-adjust"
                      onClick={() => handleAdjust(1)}
                      aria-label="Add time"
                    >
                      +
                    </button>
                  </div>
                </div>

                {selection === "custom" && (
                  <WheelPicker
                    minutes={customMinutes}
                    seconds={customSeconds}
                    onMinutesChange={setCustomMinutes}
                    onSecondsChange={setCustomSeconds}
                  />
                )}
              </GlassCard>

              <PresetManager onLoad={load} />
            </div>
          )}

          {activeView === "tasks" && (
            <div className="screen tasks-screen" key="tasks">
              <header className="screen-header">
                <div>
                  <p className="eyebrow">Workspace</p>
                  <h1>Tasks</h1>
                </div>
              </header>

              <TaskView
                tasks={tasks}
                selectedTaskId={selectedTaskId}
                dismissSignal={taskDismissSignal}
                sidebarExpanded={isSidebarExpanded}
                onSelectTask={handleSelectTask}
                onAddTask={handleAddTask}
                onUpdateTask={handleUpdateTask}
                onDeleteTask={handleDeleteTask}
                onReorderTasks={handleReorderTasks}
              />
            </div>
          )}

          {activeView === "history" && (
            <div className="screen history-screen" key="history">
              <header className="screen-header">
                <div>
                  <p className="eyebrow">Insights</p>
                  <h1>History</h1>
                </div>
              </header>

              <section className="history-task-summary">
                <div className="history-section-label">Today's tasks</div>
                {taskStatistics.length === 0 ? (
                  <div className="history-task-summary-empty">
                    No active task goals or sessions in the current period.
                  </div>
                ) : (
                  <div className="task-statistics-list">
                    {taskStatistics.map((statistic) => (
                      <div
                        className="task-statistics-row"
                        key={statistic.task.id}
                      >
                        <span
                          className="task-statistics-indicator"
                          style={
                            {
                              "--goal-progress": `${statistic.percentage ?? 0}%`,
                            } as CSSProperties
                          }
                        />
                        <div className="task-statistics-cell task-statistics-main">
                          <strong>{statistic.task.name}</strong>
                          <span>
                            {formatHistoryDuration(statistic.focusedMs)} focused
                            · {statistic.sessions} session
                            {statistic.sessions === 1 ? "" : "s"}
                          </span>
                        </div>
                        <div className="task-statistics-cell task-statistics-goal">
                          <span>
                            {statistic.task.goal
                              ? `${formatHistoryDuration(statistic.task.goal.amountMs)} / ${statistic.task.goal.duration === "custom" ? `${statistic.task.goal.customDays} days` : statistic.task.goal.duration}`
                              : "No goal"}
                          </span>
                          {statistic.percentage !== null && (
                            <strong>{Math.round(statistic.percentage)}%</strong>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <GlassCard as="section" className="history-panel">
                <button
                  type="button"
                  className="card-header history-panel-header history-panel-toggle"
                  onClick={() => setIsHistoryOpen((open) => !open)}
                  aria-expanded={isHistoryOpen}
                >
                  <span className="field-label">Recent sessions</span>
                  <span className="history-count">
                    {history.length} total{" "}
                    <svg
                      className="history-collapse-icon"
                      viewBox="0 0 16 16"
                      aria-hidden="true"
                    >
                      <path
                        d={isHistoryOpen ? "m3 6 5 5 5-5" : "m3 10 5-5 5 5"}
                      />
                    </svg>
                  </span>
                </button>

                {isHistoryOpen && (
                  <div className="history-list">
                    {history.length === 0 ? (
                      <div className="history-placeholder">
                        <h2>No sessions yet</h2>
                        <p>
                          Started focus sessions will appear here once they run
                          for more than one second.
                        </p>
                      </div>
                    ) : (
                      groupedHistory.map((group) => (
                        <section className="history-day-group" key={group.date}>
                          <button
                            type="button"
                            className="history-day-divider history-day-toggle"
                            onClick={() =>
                              setCollapsedHistoryDays((current) => {
                                const next = new Set(current);
                                if (next.has(group.date))
                                  next.delete(group.date);
                                else next.add(group.date);
                                return next;
                              })
                            }
                            aria-expanded={
                              !collapsedHistoryDays.has(group.date)
                            }
                          >
                            <span>
                              {new Date(
                                group.entries[0].startedAt ??
                                  group.entries[0].completedAt,
                              ).toLocaleDateString(undefined, {
                                weekday: "short",
                                month: "short",
                                day: "numeric",
                              })}
                            </span>
                            <svg
                              className="history-collapse-icon"
                              viewBox="0 0 16 16"
                              aria-hidden="true"
                            >
                              <path
                                d={
                                  collapsedHistoryDays.has(group.date)
                                    ? "m3 10 5-5 5 5"
                                    : "m3 6 5 5 5-5"
                                }
                              />
                            </svg>
                          </button>
                          {!collapsedHistoryDays.has(group.date) && (
                            <div className="history-day-list">
                              {group.entries.map((entry) => (
                                <details
                                  className="history-entry"
                                  key={entry.id}
                                >
                                  <summary className="history-row">
                                    <div className="history-task">
                                      {editingHistoryId === entry.id ? (
                                        <input
                                          className="history-task-edit"
                                          value={editingHistoryName}
                                          maxLength={60}
                                          onChange={(event) =>
                                            setEditingHistoryName(
                                              event.target.value,
                                            )
                                          }
                                          onClick={(event) => {
                                            event.stopPropagation();
                                            event.preventDefault();
                                          }}
                                          aria-label="History task name"
                                        />
                                      ) : (
                                        <span>{entry.taskName}</span>
                                      )}
                                    </div>
                                    <div
                                      className="history-duration"
                                      title="Focused time"
                                    >
                                      <span className="history-duration-label">
                                        {entry.isLive ? "Live" : "Focused"}
                                      </span>
                                      {formatHistoryDuration(
                                        recordFocusedMs(entry),
                                      )}
                                    </div>
                                    <div
                                      className="history-total"
                                      title="Session start and end time"
                                    >
                                      {entry.startedAt
                                        ? new Date(
                                            entry.startedAt,
                                          ).toLocaleTimeString()
                                        : "—"}{" "}
                                      –{" "}
                                      {entry.endedAt
                                        ? new Date(
                                            entry.endedAt,
                                          ).toLocaleTimeString()
                                        : "—"}
                                    </div>
                                  </summary>
                                  <div
                                    className="history-actions"
                                    onClick={(event) => event.stopPropagation()}
                                  >
                                    {editingHistoryId === entry.id ? (
                                      <>
                                        <button
                                          type="button"
                                          className="history-action primary"
                                          onClick={() =>
                                            saveHistoryEdit(entry.id)
                                          }
                                        >
                                          Save
                                        </button>
                                        <button
                                          type="button"
                                          className="history-action"
                                          onClick={() =>
                                            setEditingHistoryId(null)
                                          }
                                        >
                                          Cancel
                                        </button>
                                      </>
                                    ) : (
                                      <>
                                        <button
                                          type="button"
                                          className="history-action"
                                          onClick={() =>
                                            startHistoryEdit(entry)
                                          }
                                        >
                                          Edit task
                                        </button>
                                        {deletingHistoryId === entry.id ? (
                                          <span className="history-delete-confirm">
                                            <span>Delete?</span>
                                            <button
                                              type="button"
                                              className="history-action danger"
                                              onClick={() =>
                                                deleteHistoryEntry(entry)
                                              }
                                            >
                                              Yes
                                            </button>
                                            <button
                                              type="button"
                                              className="history-action"
                                              onClick={() =>
                                                setDeletingHistoryId(null)
                                              }
                                            >
                                              No
                                            </button>
                                          </span>
                                        ) : (
                                          <button
                                            type="button"
                                            className="history-action danger"
                                            onClick={() =>
                                              setDeletingHistoryId(entry.id)
                                            }
                                          >
                                            Delete
                                          </button>
                                        )}
                                      </>
                                    )}
                                  </div>
                                  <div className="history-details">
                                    <span>
                                      Status:{" "}
                                      {entry.isLive ? "Live" : "Completed"}
                                    </span>
                                    <span>
                                      Mode:{" "}
                                      {entry.mode === "countdown"
                                        ? "Countdown"
                                        : entry.mode === "no-target"
                                          ? "No Target"
                                          : "Counter"}
                                    </span>
                                    <span>
                                      Goal:{" "}
                                      {entry.goalLabel ??
                                        formatHistoryDuration(
                                          entry.goalMs ?? entry.durationMs,
                                        )}
                                    </span>
                                    <span>
                                      Total:{" "}
                                      {formatHistoryDuration(
                                        recordTotalMs(entry),
                                      )}
                                    </span>
                                    <span>
                                      Active:{" "}
                                      {formatHistoryDuration(
                                        recordActiveMs(entry),
                                      )}
                                    </span>
                                    <span>
                                      Focused:{" "}
                                      {formatHistoryDuration(
                                        recordFocusedMs(entry),
                                      )}
                                    </span>
                                    <span>
                                      Compensated:{" "}
                                      {formatHistoryDuration(
                                        recordCompensatedMs(entry),
                                      )}
                                    </span>
                                    <span>
                                      {entry.startedAt
                                        ? new Date(
                                            entry.startedAt,
                                          ).toLocaleTimeString()
                                        : "—"}{" "}
                                      –{" "}
                                      {entry.endedAt
                                        ? new Date(
                                            entry.endedAt,
                                          ).toLocaleTimeString()
                                        : new Date(
                                            entry.completedAt,
                                          ).toLocaleTimeString()}
                                    </span>
                                  </div>
                                </details>
                              ))}
                            </div>
                          )}
                        </section>
                      ))
                    )}
                  </div>
                )}
              </GlassCard>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

export default App;
