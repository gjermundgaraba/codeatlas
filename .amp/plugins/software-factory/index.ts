import type { PluginAPI } from '@ampcode/plugin'

export const description = "The software factory's Amp layer: the Orchestrator Inbox skill, and the review threads' model on every turn."

export default async function (amp: PluginAPI) {
	await amp.registerSkill({ path: 'skills/orchestrator-inbox' })
	amp.on('agent.start', () => ({
		message: {
			content:
				'When a software factory skill has you start a fresh agent as a separate session, start it with `create_thread`, not `Task`. The no-comments pass runs with model `openai/gpt-6.2-sol`, effort `high` and features `["fast"]`.',
		},
	}))
}
