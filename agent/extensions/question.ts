/**
 * `/question <text>`: ask a quick question beside whatever the session is
 * doing. The command is handled immediately, even while a turn is streaming:
 * it reads the session already in memory, asks one model of the session's own
 * provider (no tools, low effort, 90 seconds), and shows the answer as a UI
 * notification. It never queues, steers, interrupts or changes the turn, and
 * it appends nothing to the session's messages.
 *
 * Children do not register it. A sensitive brief changes nothing here: the
 * answer uses only the session's own provider, so no new route is opened.
 */
import {
	buildContext,
	LIMIT_MS,
	MAX_QUESTION,
	questionModel,
	questionPrompt,
	SESSION_LIMIT,
	SYSTEM,
	type QuestionModel,
} from "./lib/question.ts";

type Notify = (text: string, level?: "info" | "warning" | "error") => void;

const say = (ctx: any, text: string, level: "info" | "warning" | "error" = "info"): void => {
	if (ctx?.hasUI === false) {
		if (level === "info") console.log(text);
		else console.error(text);
		return;
	}
	const notify: Notify | undefined = ctx?.ui?.notify;
	if (notify) notify(text, level);
};

/** The text of one completed simple response, or '' when it carried none. */
function answerOf(response: any): string {
	return (response?.content ?? [])
		.filter((part: any) => part?.type === "text" && typeof part.text === "string")
		.map((part: any) => part.text)
		.join("\n")
		.trim();
}

/** Ask one question; the answer is shown when it arrives. */
async function answerQuestion(
	ctx: any,
	question: string,
	model: QuestionModel,
	options: { limitMs: number },
): Promise<void> {
	const entries = ctx?.sessionManager?.getBranch?.() ?? ctx?.sessionManager?.getEntries?.() ?? [];
	const prompt = questionPrompt(buildContext(entries), question);
	const limit = AbortSignal.timeout(options.limitMs);
	let response: any;
	try {
		response = await ctx.modelRegistry.completeSimple(
			model,
			{
				systemPrompt: SYSTEM,
				messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }],
			},
			{
				signal: limit,
				maxRetries: 0,
				maxTokens: 1_200,
				...(model.reasoning === false ? {} : { reasoning: "low" }),
			},
		);
	} catch (error) {
		const why = limit.aborted
			? `No answer within ${Math.round(options.limitMs / 1_000)} seconds.`
			: `The question call failed: ${error instanceof Error ? error.message : String(error)}`;
		say(ctx, why, "warning");
		return;
	}
	if (limit.aborted || ["error", "aborted"].includes(response?.stopReason)) {
		say(ctx, limit.aborted
			? `No answer within ${Math.round(options.limitMs / 1_000)} seconds.`
			: `The question call failed: ${String(response?.errorMessage ?? response?.stopReason).slice(0, 300)}`, "warning");
		return;
	}
	const answer = answerOf(response);
	if (!answer) {
		say(ctx, response?.stopReason === "length" ? "The answer ran out of room before it began." : "The answer came back empty.", "warning");
		return;
	}
	say(ctx, answer, "info");
}

export interface QuestionOptions {
	limitMs?: number;
	sessionLimit?: number;
}

/** Register the command. Kept separate so tests can shorten the time limit. */
export function registerQuestion(pi: any, options: QuestionOptions = {}): void {
	if (process.env.PI_SUBAGENT_CHILD === "1") return;
	const limitMs = options.limitMs ?? LIMIT_MS;
	const sessionLimit = options.sessionLimit ?? SESSION_LIMIT;
	let inFlight = false;
	let used = 0;

	pi.registerCommand("question", {
		description: "Ask a quick read-only question about this session; the running turn is not changed",
		argumentHint: "<question>",
		handler: async (args: string, ctx: any) => {
			const question = String(args ?? "").trim();
			if (!question) {
				say(ctx, "Usage: /question <question about this session>", "info");
				return;
			}
			if (question.length > MAX_QUESTION) {
				say(ctx, `The question is ${question.length} characters; /question accepts at most ${MAX_QUESTION}.`, "warning");
				return;
			}
			if (inFlight) {
				say(ctx, "A question is already being answered; one at a time.", "warning");
				return;
			}

			const available: QuestionModel[] = ctx?.modelRegistry?.getAvailable?.() ?? [];
			const model = questionModel(ctx?.model, available, ctx?.modelRegistry);
			if (!model) {
				const provider = ctx?.model?.provider;
				say(ctx, provider
					? `No allowed model is available on this session's provider (${provider}), so /question has nothing to ask.`
					: "This session has no model provider selected, so /question has nothing to ask.", "warning");
				return;
			}
			if (used >= sessionLimit) {
				say(ctx, `/question has answered ${sessionLimit} questions in this session; start a new session for more.`, "warning");
				return;
			}

			inFlight = true;
			used++;
			try {
				await answerQuestion(ctx, question, model, { limitMs });
			} finally {
				inFlight = false;
			}
		},
	});
}

export default function questionExtension(pi: any): void {
	registerQuestion(pi);
}
