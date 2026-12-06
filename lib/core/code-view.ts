import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { nameParts } from "./labels.ts";
export const CodeView = <M>(h: Html.H<M>, text: string) => h.code.children(...nameParts(text).flatMap((part, i): View.Input<M>[] => (i ? [h.wbr, h.span.children(part)] : [h.span.children(part)])));
