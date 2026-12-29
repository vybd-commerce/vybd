// M4: each person's own space in a brand: private memory and tasks. Their Claude reaches it over MCP.
export {
  editMemory,
  forgetMemory,
  getMemory,
  markPromoted,
  MEMORY_TEXT_MAX,
  MEMORY_TITLE_MAX,
  recallMemory,
  saveMemory,
  type MemoryNote,
} from "./memory";
export {
  createTask,
  depthFor,
  getTask,
  listTasks,
  openTaskCount,
  subtasksOf,
  TASK_LISTS,
  TASK_STATUSES,
  teammateName,
  updateTask,
  type NewTask,
  type TaskChange,
  type TaskList,
  type TaskRow,
  type TaskStatus,
} from "./tasks";
export { addLane, claimLane, laneByKey, laneKeyOf, LANE_LIMIT, LANE_TITLE_MAX, listLanes, releaseLane, removeLane, renameLane, type LaneRow } from "./lanes";
