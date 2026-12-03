/** Runs pushed commands one at a time in arrival order and answers `want_result` (§4). */
import type { CommandDispatcher } from "./commands.js";
import { errorText, type Logger } from "./log.js";
import { CommandError, type CommandEvent, type JsonObject } from "./protocol.js";

export type ResultSender = (
  commandId: string,
  outcome: { success: true; result?: JsonObject } | { success: false; error: string },
) => Promise<void>;

/** Commands whose result HA needs even without `want_result` (they feed the camera entities). */
const ALWAYS_ANSWER = new Set(["screenshot", "webcam_snapshot"]);

export class CommandRunner {
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly dispatcher: CommandDispatcher,
    private readonly sendResult: ResultSender,
    private readonly log: Logger,
  ) {}

  /** Queues a command; the returned promise settles when it has run (for tests). */
  enqueue(command: CommandEvent): Promise<void> {
    this.queue = this.queue.then(() => this.execute(command));
    return this.queue;
  }

  private async execute(command: CommandEvent): Promise<void> {
    const answer = command.want_result || ALWAYS_ANSWER.has(command.command);
    let outcome: Parameters<ResultSender>[1];
    try {
      const result = await this.dispatcher.run(command.command, command.data, command.command_id);
      outcome = result === undefined ? { success: true } : { success: true, result };
    } catch (error) {
      const message = error instanceof CommandError ? error.code : errorText(error);
      this.log.warn(`command ${command.command} failed`, errorText(error));
      outcome = { success: false, error: message };
    }
    if (!answer) return;
    try {
      await this.sendResult(command.command_id, outcome);
    } catch (error) {
      this.log.warn(`could not send result for ${command.command}`, errorText(error));
    }
  }
}
