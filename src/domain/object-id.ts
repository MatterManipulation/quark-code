// Git object ids, shared by schemas that the view declaration reads.
import * as Schema from "effect/Schema";

export const ObjectId = Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/));
