import type { ExtensionAPI, ExtensionCommandContext, RegisteredCommand } from '@earendil-works/pi-coding-agent';
import type { FeatureId } from './features.ts';

export type CommandHandler = (args: string, ctx: ExtensionCommandContext) => Promise<void>;

export interface CollectedCommand {
  readonly handler: CommandHandler;
}

/** Disabled features never register, so their commands are missing here. */
export interface CommandRegistry {
  add(feature: FeatureId, name: string, command: CollectedCommand): void;
  command(feature: FeatureId, name: string): CollectedCommand | undefined;
}

export function createCommandRegistry(): CommandRegistry {
  const collected = new Map<string, CollectedCommand>();
  const key = (feature: FeatureId, name: string) => `${feature}\0${name}`;
  return {
    add(feature, name, command) { collected.set(key(feature, name), command); },
    command(feature, name) { return collected.get(key(feature, name)); },
  };
}

/** Records each registerCommand call of one feature, then forwards it to Pi. */
export function wrapCommandRegistration(pi: ExtensionAPI, feature: FeatureId, registry: CommandRegistry): ExtensionAPI {
  return new Proxy(pi, {
    get(target, property, receiver) {
      if (property === 'registerCommand') {
        return (name: string, options: Omit<RegisteredCommand, 'name' | 'sourceInfo'>) => {
          registry.add(feature, name, { handler: options.handler });
          return target.registerCommand(name, options);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
