import type { Config } from './config.js';
import type { Executor } from './client.js';
import { runNative } from './native.js';
import { runModel } from './model.js';
export function executor(config: Config): Executor {
  return {
    capabilities(id) {
      const instance = config.instances.find((i) => i.id === id);
      if (!instance) throw new Error('Unknown local instance');
      const agent = instance.adapter !== 'openai-compatible';
      if (agent && process.platform !== 'darwin')
        throw new Error(
          'Native repository agents are not enabled on this operating system',
        );
      return {
        imageInput: false,
        fileInput: false,
        fileOutput: agent,
        tools: agent,
        nativeSessions: agent,
        streaming: true,
        cancellation: true,
        usage: true,
        readOnlyEnforced: agent,
      };
    },
    async execute(work, signal, emit) {
      const instance = config.instances.find((i) => i.id === work.instance.id);
      if (
        !instance ||
        instance.adapter !== work.instance.adapter ||
        instance.model !== work.instance.model
      )
        throw new Error('Instance binding differs');
      return instance.adapter === 'openai-compatible'
        ? runModel(instance, work, signal, emit)
        : runNative(config, instance, work, signal, emit);
    },
  };
}
