import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Command, Flag, GlobalFlag } from "effect/cli";
import { loadAtlas, type Atlas, type Io } from "./io.ts";

export const opt = <A>(f: Flag.Flag<A>) => f.pipe(Flag.optional, Flag.map(Option.getOrUndefined));
export const bool = (name: string, description: string) => Flag.Boolean(name).pipe(Flag.withDefault(false), Flag.withDescription(description));
export const json = bool("json", "print the result as JSON, for agents");
export const AtlasDir = GlobalFlag.Setting("atlas")({ flag: opt(Flag.String("atlas").pipe(Flag.withFallbackConfig(Config.String("ATLAS_DIR")), Flag.withDescription("the atlas directory (default: $ATLAS_DIR, else cwd or its parents)"))) });
export const withAtlas = <A, E, R>(f: (atlas: Atlas) => Effect.Effect<A, E, R>) => AtlasDir.pipe(Effect.orDie, Effect.flatMap(loadAtlas), Effect.flatMap(f));
export const described = (text: string) => Command.withDescription(text);
const atlasCommand = withAtlas((): Io<void> => Effect.void);
export type AtlasCommand = Command.Command<any, any, {}, Effect.Error<typeof atlasCommand>, Effect.Services<typeof atlasCommand>>;
