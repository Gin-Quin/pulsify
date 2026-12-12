# Pulsify binary protocol

Default envelope version **1**, optional grouped envelope **2**, state envelope **3**
and compact write envelope **4**. Envelope 1 also carries [presence](#presence-kind-7),
which relays forward and never store.
All envelopes and core payloads use operations version **3**. Earlier operation
versions are unsupported.
The native core has no
runtime dependency on json-joy or Yjs. The TypeScript implementation uses
`@gin-quin/codec` 2.1.0. The [Rust crate](../crates/pulsify-protocol) implements
the envelope independently and keeps operation bytes opaque.
[Shared byte fixtures](../fixtures/protocol.json) are the compatibility
authority. Regenerate them only for an intentional wire change with
`bun scripts/generate-fixtures.ts`.

Operation format 1 from the previous json-joy implementation is not accepted.
Changing a stored document's migration `version` does not translate an older
wire format into the new operation format.

## Scalar encoding and framing

- `uint`: unsigned base-128 varint; seven payload bits per byte and a high
  continuation bit. Envelope integers must be safe JavaScript integers in
  `[0, 2^53 - 1]`, subject to the positive-clock rules below.
- `string`: `uint` UTF-8 byte length followed by the bytes. Document IDs are
  opaque strings and need not be UUIDs.
- `boolean`: one byte, 0 or 1.
- `bytes`: `uint` byte length followed by the payload.
- Arrays: `uint` element count followed by the elements. Tuples have no count.
- Objects: fields in the exact schema order, without property names or padding.

A WebSocket message contains one complete frame. Stream transports supply
framing themselves, for example an external length prefix. Arbitrary
concatenation is rejected as trailing data. Encoders emit the valid scalar
representations above; malformed scalar acceptance otherwise follows codec's
reader behavior. The independent Rust decoder additionally enforces strict
scalar checks and its collection limits.

```text
protocolVersion:uint = 1
operationsVersion:uint = 3
kind:uint
...variant fields
```

Every variant starts with `docId:string, requestId:uint`, in that order.

| Kind | Name | Remaining fields, in wire order |
| --- | --- | --- |
| 1 | connect | vv:vector |
| 2 | sync | found:boolean, complete:boolean, vv:vector, rows:row[] |
| 3 | syncBack | vv:vector, rows:row[] |
| 4 | update | vv:vector, rows:row[] |
| 5 | ack | vv:vector |
| 6 | error | code:string, message:string |
| 7 | presence | peer:uint, to:uint, event:uint, subject:string, channel:string, state:bytes |

A session serves one document. `requestId` correlates a request and response;
server pushes use update with request ID zero. A connect request can receive
several sync pages with the same ID. Only the last has `complete = true`.
A client may send connect again on an established session, to check that it
still answers (on the browser's `online` event, or as the WebSocket
connector's heartbeat after 30 s without a received frame); it is answered
like the first one. A client's request timeout counts inactivity: each page
restarts it.
Reference relays acknowledge accepted history in memory. A relay using durable
storage must commit the database transaction before sending its ack.

Error codes include `INVALID_MESSAGE`, `UNSUPPORTED_VERSION`, `NOT_FOUND`,
`INCOMPATIBLE_DOCUMENT`, `CLOSED`, `TIMEOUT`, `CONNECTION_FAILED`, `CONFLICT`,
`LIMIT_EXCEEDED`, `HISTORY_UNAVAILABLE` and `FORBIDDEN`. A server may pin a
session to one document before its connect frame and may open it read-only:
connect and sync are served, and every syncBack or update is answered with a
`FORBIDDEN` error without storing or forwarding its rows. A client without
local history sends no upload frame and therefore reaches `synced` as a reader.
Authorization never enters the replicated document; sub-pulse IDs prefixed by
their parent ID let a server derive routing and inherited roles from the ID.
Every frame names its document, so a transport may also multiplex several
document sessions over one connection and route by `docId`; the
[cloud session protocol](CLOUD.md) does this for every document of a root.
Unknown versions and kinds are rejected. A breaking
message change increments the envelope or operation version; application data
migrations increment the stored document version instead.

## Presence (kind 7)

Presence is live state that each connected session publishes for itself:
who is here, a pointer, a selection. It is not part of a document: it has no
row, no vector, no acknowledgement and no storage. A relay forwards the frame
to the other sessions of the document and keeps nothing.

```text
protocolVersion:uint = 1
operationsVersion:uint = 3
kind:uint = 7
docId:string
requestId:uint = 0
peer:uint       // the session that sent the frame; 0 from a client
to:uint         // the only peer to deliver it to; 0 for every other peer
event:uint      // 0 join, 1 state, 2 clear, 3 leave
subject:string  // who the relay authenticated, or empty; empty from a client
channel:string  // channel key; empty in a leave, never otherwise
state:bytes     // the encoded state; empty unless event = 1
```

A **peer** is one session of one document, numbered by its relay with a
positive safe integer that no other open session of that document uses. It is
not an actor ID: readers have a peer number and no actor, and a reconnection
is a new peer. A **channel key** is the channel name, `#`, and the first eight
hexadecimal digits of the schema's layout fingerprint, so sessions with
another schema never decode each other's bytes. `state` is the codec encoding
of the channel's schema.

| Event | Sent by | Meaning |
| --- | --- | --- |
| 0 join | client | "Send me your state in this channel." The others answer with a state whose `to` is the joiner. |
| 1 state | client | The sender's state in the channel, replacing the previous one. |
| 2 clear | client | The sender has no state in the channel any more. |
| 3 leave | relay | The session ended: it has no state in any channel any more. |

A client sends a join for each channel it holds when a session is
established and when it joins a channel later, followed by its state if it
has one. It sends nothing while its state does not change: there is no
heartbeat.

A relay, on a presence frame from a session:

1. rejects it like any invalid frame when it does not decode or when a client
   sends a leave, and rejects or drops it when the session is not connected
   to the document;
2. replaces `peer` with the session's number and `subject` with the identity
   it authenticated (or the empty string), whatever the client wrote;
3. forwards it to the session numbered `to`, or to every other session of the
   document when `to` is zero, and never to the sender;
4. forwards only to sessions that have sent a presence frame themselves:
   earlier clients reject kind 7;
5. may drop frames beyond a rate (the reference relays forward 200 per
   session and second) instead of failing the session.

When a session ends (transport closed, document unsubscribed, access
revoked), the relay sends a leave with that session's number to the
document's other presence sessions. Readers may send presence: it is not a
write.

A client uses one relay for the presence of a document: the first of its
connectors, in order, whose session relays presence, until that session
fails. Peer numbers of two relays are unrelated and are never merged. When
its session ends, a client forgets every peer it knew; the next session
starts with joins. A receiver ignores frames for channels it does not hold
and states it cannot decode: presence never fails the synchronization of the
document.

Bounds: a state holds at most 16 KiB, a channel key or a subject at most 256
UTF-16 units. A decoder must not allocate more than those bytes can describe:
the reference implementation refuses channel schemas with an array or set of
zero-byte elements, the only collections a length alone could inflate. Stores, `decodeMessage` and the Rust crate reject kind 7. A
client sends it only to an endpoint known to relay it
(`ConnectorSession.presence`): the memory connector, a WebSocket connector
created with `presence: true`, and a cloud server whose welcome says so.

## Actor sequences, vectors and immutable rows

A vector is an array of `[sid:uint, clock:uint]` tuples, strictly sorted by
actor ID with no duplicates. Each clock is a positive, exclusive end of
contiguous, causally complete history. The empty vector means no known rows.
For example `[[65536, 4]]` covers actor transactions 1, 2 and 3.

```text
row:
  docId:string
  sid:uint
  clock:uint
  span:uint
  dependencies:vector
  operations:bytes
```

The envelope allows ranges `[clock, clock + span)` with `sid >= 65536`,
`clock >= 1`, `span >= 1` and a safe integer end. Each actor starts at
sequence 1 and increments once per transaction, independently of the number
of operations or characters it contains: a row's operations are the
transaction `clock`. A writer always emits **span = 1**. A larger span also
covers the `span - 1` transactions that followed, which were
[replaced](#fields-without-history) and are no longer stored. Observing
another actor never creates a gap in this sequence. Lamport time is a
separate integer inside the payload.

An actor ID belongs to one writing replica at a time. It may pass to a later
replica, as when a browser tab closes and another one reuses its ID, only if
the new holder first obtains every row the ID has written to the document and
continues at the next sequence number: writing an older clock again forks the
actor's history. `pulsify-core` leases and reuses IDs this way; see
[Actor IDs](../packages/pulse/README.md#actor-ids).

An actor ID names no user, and nothing in a row says who wrote it: frames
are unchanged by authentication. An endpoint that authenticates its sessions
may record which account an actor belongs to and which account sent each
row, as [Pulsify Cloud](CLOUD.md#authors) does since Pulsify 16. A relay
uploads rows of other actors too, so the sender of a row is not always its
writer.

Dependencies capture the complete applied frontier observed before the
transaction. A later transaction by the same actor declares its predecessor
end. Rows stay pending until their actor prefix is contiguous and every
cross-actor dependency is covered. A received maximum sequence is never
advertised as a completed frontier merely because its bytes are present.

Identity is `(docId, sid, clock)`, and the operations at an identity are
immutable. Retransmission is idempotent; changed operations at an existing
identity and actor forks are conflicts. A span is not part of the identity:
it only grows, as the holder learns that later transactions were replaced. A
batch is accepted atomically. To find missing rows, select
`row.clock + row.span > peerClock` for each actor, using zero for actors
absent from the peer vector, and send them with their spans: a store computes
each span from the next row it holds (see [Replacing](#fields-without-history)). Optional
state deltas are described below.

The in-memory journal exposes copies through its public row APIs. Runtime-only
borrowed-row methods must not be exposed to callers or mutated. Relays can
validate and store the envelope without decoding document values. A client
prevalidates available operations, references, schema compatibility, constants
and metadata before committing its journal and applying the changes.

[Database adapters](STORAGE.md) use these range and dependency columns directly.
`appendEncoded` decodes the frame envelope once and stores the operation bytes
without reading or materializing the document. PostgreSQL performs append and
causal promotion in one database call. SQLite provides the same
logical interface. Database acceptance of an opaque row does not replace
application authorization or client-side operation validation.

## Operation payload version 3

The payload uses a fixed codec schema, not executable schemas from peers.
Its schema is defined in [operations.ts](../packages/pulse/source/core/operations.ts).

```text
version:uint = 3
lamport:uint
schema:string
ops:operation[]
```

`lamport` is positive and advances beyond the highest applied Lamport time
when a local transaction is generated. In document version 1, `schema` is empty
without a runtime schema, or the 32-character compatibility fingerprint of its
resolved codec layout graph, constant/frozen/rich-text/plain-text/counter/versioned annotations and tree roles. Versions 2+
produced by current definitions use `m<version>:<chainFingerprint>` instead.
This reuses the existing string field; operation payload and envelope versions
do not change. Historical V1 writes remain addressable by their original identity.
These fingerprints detect incompatibility; they are not authentication.

The chain uses the same four-stream 32-bit fingerprint function as layout hashes.
Its input is the codec encoding of `object({previous:"string", version:"uint",
schema:"string"})`. For V1, `previous` is the document kind; for version N > 1,
it is the full chain fingerprint at N - 1. `schema` is that version's layout hash,
or the empty string when no runtime schema was declared. Thus changing any prior
schema or annotation changes all subsequent identities. Callback source text is
deliberately excluded; a callback-only change with identical schemas is not
detectable. TypeScript-only shapes have no runtime layout to fingerprint.

Definitions cache these identities and the identity-to-version map once; documents
share them. Incoming current-version identities use the existing equality check,
historical versions use a map lookup. Unknown identities within a known version
raise `MIGRATION_DRIFT` before journal application; newer version numbers raise
`INCOMPATIBLE_DOCUMENT` instead. Compare the chain at the same version, not at
different peers' latest versions. Root metadata and migration version writes must
match their registered identity. Layout-only identities from old migrated clients
do not establish a verified chain: applications must explicitly upgrade those
histories; current definitions do not silently accept them as current versions.

Each operation starts with its numeric `kind:uint`, followed by these fields:

| Kind | Meaning | Fields in order |
| --- | --- | --- |
| 0 | Initialize or replace document root | value:encodedValue |
| 1 | Assign object register | target:string, field:fieldRef, value:encodedValue |
| 2 | Delete object register | target:string, field:fieldRef |
| 3 | Sequence insertion/deletion | target:string, after:string, deletes:string[], values:encodedValue[] |
| 4 | Replace an array entry's value | target:string, entry:string, value:encodedValue |
| 5 | Set or remove text attributes | target:string, entries:string[], attributes:codec-unknown |
| 6 | Move array entries | target:string, entries:string[], after:string |
| 7 | Assign object register, keeping no history | target:string, field:fieldRef, value:encodedValue |
| 8 | Delete object register, keeping no history | target:string, field:fieldRef |
| 9 | Time of the transaction | time:uint |
| 10 | Restore the document at a version | version:vector, generation:uint |
| 11 | Set or remove text attributes of a range of entries | target:string, first:string, count:uint, attributes:codec-unknown |
| 12 | Insert text characters with optional shared attributes | target:string, after:string, text:string, attributes:codec-unknown |
| 13 | Delete a range of sequence entries | target:string, first:string, count:uint |
| 14 | Serials the preceding operation allocates | count:uint |

Kinds 7 to 9 were added in Pulsify 13, kinds 10 and 11 in Pulsify 15, and
kinds 12 and 13 in Pulsify 17, and kind 14 in Pulsify 21, without a new payload version: an older decoder rejects
a payload that contains one, and a newer decoder reads every earlier payload.
All operation kinds use payload version 3. Encoders and decoders require this
version for ordinary, grouped and state envelopes. The Rust relay uses operations
version 3 in both its ordinary and grouped envelopes; inner rows remain opaque.

Kind 12 inserts the non-empty, well-formed Unicode string `text` into text node
`target`, creating one RGA entry per Unicode code point chained after `after`
using the transaction's normal ordinal allocator. When `attributes` is not
`null`, it is a plain attribute object applied to every inserted entry with the
transaction's stamp (subject to the same `plainText()` restriction and
4,194,304 range-mark budget as kind 11). Kind 13 deletes the `count` contiguous
entries starting at `first` (`actor:clock:serial`) in sequence `target`, subject
to the same range-mark budget and non-tuple / non-relocation rules as kind 3.

An array move allocates one new RGA position token per source entry, in source
order using the transaction's normal ordinal allocator. Each token references
the original logical entry and is chained after the preceding new token; the
first is anchored after `after`. Tokens participate in the immutable insertion
tree but contain no copied values or child nodes. Visible order traverses that
tree and emits an original entry only at its winning position, unless deleted.
The winning move uses `(lamport, actor, clock)` order; repeated moves of one
entry within one transaction use the last operation. Original entry IDs remain
the targets of replacement, deletion and nested edits. Position-token IDs can
be anchors but cannot be move sources or replacement/deletion targets. Move
sources must be distinct original entries in the same variable-length array;
tuples and text reject kind 6. Every source and anchor must be causally covered.

Deletes tombstone the logical element, so no move can resurrect it. A losing
position token remains a valid anchor, including for concurrent insertions made
after that position. A block's elements resolve positions independently under
overlapping concurrent moves. No sequence cycle can arise because every new
position references an already causally known token or an earlier token in the
same transaction; moves never rewrite an old token's insertion edge.

### Tree representation

`tree(elementSchema)` uses a codec record of objects with `data:elementSchema`,
`location:{parent:string,position:string}` and `deleted:boolean`. Tree/node/location
roles participate in schema fingerprints; an ordinary record with the same fields
does not have the same public mutation contract. Payload data stays under stable
CRDT node IDs. A tree move replaces one complete location register using kind 1;
its parent and sibling position cannot merge independently. Direct mutations of
location fields, record removal/replacement and clearing a deletion flag are
rejected before journal application, including scalar/grouped fast paths.

Tree IDs created after initialization are `n<actor>:<clock>` with an optional
positive decimal collision suffix when importing snapshots. New ID keys are
immutable, and their prefix must match the creating transaction. Initialization
can restore existing IDs and tombstones. Positions are lowercase hexadecimal
strings made of four-character base-65536 digits, with a nonzero final digit.
Generated keys append the actor and clock (each padded to 14 hex characters),
then `0001`. Creation and move operations validate this suffix against their
transaction and cannot reuse a minted key within the same patch or a retained
key in the tree. Restoring snapshots also avoids collisions with existing ranks,
including tombstones. Initializers reject duplicate positions across nodes. Comparison is lexicographic, with
node ID as a deterministic fallback for ties.

The public forest is a pure projection of all winning location registers. A
missing parent becomes a root. Each parent cycle is broken by projecting its
lexicographically smallest node ID as a root; stored edges are not mutated.
Deleted nodes and descendants with deleted projected ancestors are hidden.
Thus an offline descendant move out can survive deletion of its previous
ancestor, while a move into a deleted subtree is hidden. Projection recomputes
from raw registers, so receive order and duplicate delivery cannot change the
final forest. This is a cycle-breaking LWW projection, not Loro/Kleppmann's
move-history algorithm. The API documentation describes its conflict outcomes.

`fieldRef` is an untagged codec union: variant index 0 followed by a string
key, or variant index 1 followed by a numeric field slot. Slots are zero-based
within an object layout, in codec field declaration order. A single-version
schema can use these slots; migration-capable definitions use string keys so
that earlier layouts retain their field identities.

Node and sequence-entry IDs are strings of the form `sid:clock:ordinal`.
Ordinal allocation follows deterministic traversal and operation order within
the creating transaction. Typed object traversal follows schema field order,
not the input object's property order. References must resolve to a known node
or entry and be covered by dependencies, or refer to a value created earlier
in the same transaction. The empty `after` string denotes the sequence head.

```text
encodedValue:
  layout:uint
  data:bytes
  constants:string[][]
  texts:string[][]
```

| Layout | Encoding of data |
| --- | --- |
| 0 | codec's `unknown` schema for supported generic document values |
| 1 | Root application schema extended with id:string, kind:string, version:uint, generation:uint |
| 2 and above | The selected definition's compiled layout at index `layout - 2`, using that layout's original codec schema |

The application schema is configured locally. It is not shipped with each
patch. `data` must be consumed completely by the selected codec. The same
application value can be encoded with that original codec schema outside
Pulsify. Root metadata and operation framing are additional protocol layers.

`constants` and `texts` are paths relative to this value, represented as string
segments; `[]` marks the whole value. They preserve captured constants and
rich-text initialization markers. Declared schema annotations (`constant`,
`frozen`, `constantPaths`, `richTextPaths`) are also applied by the compiled
layout; a frozen value is stored as one immutable value. Marker paths must resolve to present values, text
markers require strings, and constants cannot simultaneously be collaborative
text. Public generic values are finite numbers, bigint, well-formed Unicode strings,
booleans, null, undefined, dense arrays, plain objects and copied binary leaves.
A `Map` given as a generic value is stored as the plain object of its keys'
canonical strings.

## Fields without history

A register keeps its last value only unless its schema is wrapped in
`versioned()`. Its writes are kinds 7 and 8: kinds 1 and 2 for every replica
that applies them, with the same last-writer order. They differ in what is
kept. A row whose payload is **exactly one** kind 7 or 8 operation is a
*last-value row*. A holder keeps few of them per register: see
*Replacing* below. The value of a kind 7
creates no node: a scalar, bytes, or a frozen value. A receiver rejects one
that would, so no operation can address into a row that disappears.

A register is identified without a schema, by the bytes of `target` and
`field` as they are encoded in the operation. A store reads them, and
`lamport`, from the head of the payload:

```text
version:uint = 3, lamport:uint, schema:string, count:uint = 1,
kind:uint = 7 | 8, target:string, field:fieldRef, …
```

**Replacing.** A holder must keep, for each register, at least each actor's
newest last-value row it has received, and it may drop any write it knows is
replaced: an older write of the same actor to the same register, or a write
whose `(lamport, sid)` is smaller than that of another write it holds to the
register. The in-memory journal keeps the greatest `(lamport, sid)` within
each migration schema. It keeps different schemas separate because legacy
last-value rows may belong to different field epochs. Pulsify 21 uses regular
writes for a root field once its epoch advances, even for scalar assignments
and deletions. A store keeps each actor's newest write and never compares
actors. Every replica picks the winner when it applies the rows.
The sequence numbers of a dropped
write hold nothing. When it serves rows, a holder still covers each actor's
sequence without holes from the receiver's frontier to its own: a row's
`span` grows over the dropped writes that follow it. Where no row precedes
them (the actor's first rows, or the receiver's frontier falls among them),
it sends a **gap row**: the four bytes `03 01 00 00`, a payload without
operations, whose dependencies are `(sid, clock)` when `clock > 1`. A gap row
is applied by nobody. So version vectors, dependencies and the selection of
missing rows are unchanged. What a peer cannot count on any more is to
receive every transaction: it receives those that still matter.

**Receiving.** A row is judged against the receiver's frontier for its actor:

- It starts **at** the frontier: appended as before. A span above one moves
  the frontier past the replaced transactions it covers.
- It starts **after** the frontier: it waits, as before. A waiting row whose
  start falls inside the span of another row of its actor was replaced: it is
  dropped. Two rows with the same start keep the longer span.
- It starts **below** the frontier: the receiver either holds a row that
  starts there, whose operations must be the same (otherwise a conflict), or
  holds none because it replaced that transaction itself: the row is ignored.
  If its span ends beyond the frontier, the receiver advances its frontier to
  that end, by growing its last row or adding a gap row, and passes that gap
  on to whoever it forwards rows to.

A receiver never removes a row it holds because a peer's span says so: it
removes rows on its own evidence only, the newer write to the same register.
A relay forwards the rows of an upload as it received them, whenever the
upload made anything applicable: each receiver judges them against its own
frontier.

Sequences, text, array moves, container assignments (a value that creates
nodes), transactions of several operations, and every write under
`versioned()` are not last-value rows: they are kept. The scalar transports
of envelopes 2, 3 and 4 carry kind 1 rows only. Rows written before version
13 are all kind 1 and stay as they are.

**Time.** A write under `versioned(…, { timestamps: true })` is followed, in
the same transaction, by one kind 9 operation: the writer's clock in
milliseconds since the Unix epoch. It is the last operation, never the only
one, and changes no state. Since version 15, when the root itself records
times, every transaction of the document carries one: the root, sequence and
attribute operations and migrations too.

`versioned()` enters the layout fingerprint as a `versioned:` prefix of the
layout kind (`timed:` with timestamps), on the marked layout and on every
layout inside it. Identities of schemas without the marker are unchanged, so
a document created before version 13 keeps its identity: its stored rows stay
valid, and its new writes to fields without history are kinds 7 and 8.
Changing whether a field is versioned is a schema change, made by a
migration step, and needs no rewrite of the value: only the kind of the
following writes changes.

## Generations and restores

A document is created at generation 0. A **restore** gives it a new root
whose `generation` is the current one plus one. Every node of that root has a
new ID, `actor:clock:serial` of the restoring transaction, as in any kind 0.

The root of a document is the one with the greatest `generation`, then the
greatest `(lamport, actor, clock)` stamp. Before version 15 only the stamp
decided, and a root with a generation other than zero was rejected: **versions
before 15 cannot read a restored document.**

Operations addressed to nodes of another root are still valid rows: they are
stored, forwarded and applied to nodes that are not part of the document.
Nothing is compared or rejected, so replicas converge whatever the order in
which restores and such edits arrive, and whatever their Lamport clocks.
Edits made to an earlier generation are thereby discarded, and of two
restores made apart one root wins everywhere, with the edits that followed
it; the edits that followed the other one are discarded with it. A writer
that has applied a restore addresses the nodes of the winning root.

A restore takes one of two forms.

**By version (kind 10).** The transaction holds this operation alone, and
its time if the root records them. `version` is a vector its dependencies
cover, and `generation` is at least 1; a receiver rejects anything else.
Every replica builds the root itself, from the rows of its journal below
`version`:

- **The rows.** Exactly one row per sequence number below the vector, none
  of them a last-value write (kinds 7 and 8), a gap row, or a row whose span
  covers a sequence number below the vector. Where a write replaced another,
  replicas hold different rows and would build different roots: a receiver
  rejects such a restore, and a writer uses the other form. A replica that
  holds a state without its operations
  ([envelope 3](#optional-state-deltas-envelope-3)) first obtains them: the
  reference client keeps the rows aside, requests the history, then applies
  them.
- **The value.** The state those rows give does not depend on the order in
  which they are applied. The root value is the stored value of its root:
  counters as their totals, tree records with their IDs and positions, texts
  as all their characters, structural anchors of editor bindings included,
  and its own `generation`. A text also keeps the anchors that were deleted
  and still redirect or remove their node, which bindings read from deleted
  anchors too: they are built with the others, then deleted. A restore among
  those rows is itself rebuilt the same way.
- **The IDs.** Nodes are numbered as a kind 0 numbers them, visiting the
  fields of an object in the order of its schema and the keys of any other
  object in ascending UTF-16 order: the order in which a replica received
  concurrent keys must not matter.
- **The schema.** The root keeps the `version` it had, and is built with the
  schema of that version. A replica that knows later versions then migrates
  it like any document it loads.
- **Fields.** Only what the schema of that version declares is built: a
  restore omits any retired root fields still in storage, including the
  texts they held.
- **Attributes.** Each character takes the attributes its source carried
  (`null` and absent ones aside), with the stamp of the restore. Stamps are
  what decides between the structural anchors that name one editor node, so
  each of them first takes, for every attribute it has other than the
  removal flag, the value of the newest write among them.

A writer checks a restore as a receiver would before it writes it: a row
that other replicas refuse would keep the document from loading.

**By content (kind 0).** The transaction starts with a kind 0 whose root has
the next `generation` and the writer's latest `version`; the root must fit
the patch. The characters of its texts are those of the source, and their
attributes follow in the same transaction as kind 11 operations, then a
kind 3 that deletes the anchors that were deleted in the source.

Kind 11 is kind 5 for entries one transaction created in a row: `first`
names an entry `actor:clock:serial`, and the operation covers the `count`
entries `serial` to `serial + count - 1` of that transaction, which must all
be entries of `target`. A range is a few bytes whatever it covers, so what
the ranges of one transaction write is bounded instead: their counts, each
multiplied by its number of attributes (at least one), add up to at most
4,194,304. A restored text
costs one such operation per stretch of characters that share their
attributes; where that still exceeds a patch, the rest follows in the
writer's next transactions.

`getPulseHistory` orders the transactions a journal holds by `(lamport,
actor, clock)`, moving a transaction after the ones it depends on when its
Lamport clock says otherwise. The version of a transaction is the join of its
dependencies and its own end, over everything before it in that order: the
rows below that vector are exactly that prefix.

## Collaborative semantics and schemas

Object fields are inline LWW registers. Their deterministic order is
`[lamport, sid, clock]`. Deletion retains its register stamp, so older writes
cannot resurrect it; a causally later assignment can reinsert it. Scalars do
not need separate collaborative node allocations.

Arrays and rich text use an RGA with stable entry IDs, insertion anchors and
permanent deletion tombstones. Concurrent insertions use the deterministic
stamp order at their shared anchor. Descendants of a deleted anchor retain
their place in the sequence. Kind 4 changes an existing array entry's LWW
value without creating an additional entry; concurrent replacements therefore
preserve cardinality. Updating a deleted entry does not resurrect it.

Plain string fields are atomic LWW values. Explicit rich-text fields create
one entry per Unicode code point, including an emoji as one position. Text
insertion/deletion uses kind 3; replacing a text entry through kind 4 is
rejected. Kind 5 applies independent LWW attributes to character IDs. `null`
or `undefined` removes an attribute. Plain snapshots and JSON output contain
the text string; `toDelta()` exposes runs and formatting. An insertion with
attributes emits insertion and formatting operations in the same atomic
transaction.

A `plainText()` field is the same sequence without attributes: one entry per
Unicode code point, edited with kind 3 only. Kind 5 targeting it is rejected
when the patch carries the current schema identity; a patch written under an
earlier schema version, where the field was rich text, still applies and its
attributes are ignored. Assigning a string to an existing plain text emits one
kind 3 operation that deletes and inserts the differing middle, found by
trimming the common prefix and suffix, instead of a kind 1 replacement; an
unchanged string emits nothing. The role enters the layout fingerprint as the
kind `plainText:<kind>`, so identities of schemas without plain text are
unchanged, and peers older than version 12 reject documents that declare it.
The public API addresses characters by UTF-16 code unit; no wire field does.

A `counter()` field is a `float64` holding an integer in its parent value, and
a counter underneath: creating it allocates one node ID, like an object,
holding one LWW register per actor. The initial value, when nonzero, is the
count of the creating actor. A change is a kind 7 operation (kind 1 under
`versioned()`) targeting the
counter node, whose `field` is the numeric `fieldRef` of the writing actor's
ID and whose value is that actor's new count, a safe integer that may be
negative, in the counter's own `float64` layout. The counter's value is the
sum of its registers. An actor's writes are totally ordered, so each register
holds its actor's latest count without a merge function. Incrementing,
decrementing and setting differ only in the count they write: a set writes
the actor's count plus the difference between the requested value and the sum
it observes. Assigning a number to a field that holds a counter is that set,
not a kind 1 replacement of the field; equal values emit nothing. A string
`field`, another actor's register, a value that is not a safe integer, and
kind 2 are rejected.

A count is therefore an ordinary `float64` register write, and its register
is its actor's alone: a journal or a store holds one row per actor for a
counter, whatever the number of changes. Under `versioned()` every change is
kept, and a run of one actor's counts is grouped by envelope 2, condensed to
its last count by envelope 3, and a lone change travels as a compact write
in envelope 4, under the same conditions as an object field. The role enters the layout
fingerprint as the kind `counter:<kind>`, so identities of schemas without
counters are unchanged, and peers that do not know counters reject documents
that declare one.

A `record(value)` is an object node with one LWW register per string key. Codec
3 renamed it from `map(value)`; its bytes are unchanged and its layout keeps the
fingerprint kind `map`, so identities of schemas written before version 13 are
unchanged.

A `map(key, value)` is the same node with typed keys. A key is never sent in
its own type: it is its **canonical string**, the only spelling accepted for
that key.

| Key schema | Canonical string |
| --- | --- |
| `string` | the string itself |
| `int`, `int32`, `int64` | ECMAScript `Number::toString` of a safe integer, `-0` written `0` |
| `uint`, `uint32`, `uint64` | the same, non-negative |
| `float64` | ECMAScript `Number::toString` of a finite number, `-0` written `0` |
| `boolean` | `true` or `false` |
| `bigint` | decimal digits, `-` when negative, no leading zero, never `-0` |

The `field` of a kind 1 or kind 2 operation on a map node is always the string
variant of `fieldRef` holding that canonical string. An encoded value holds a
map as the codec record of its canonical strings (not as the codec `map`
schema), and `constants` and `texts` paths use the same strings, so one key has
one spelling everywhere. A string that is not canonical for the key schema
(`01`, `1.0`, `1e0`, `+1` for an integer) is rejected before journal
application, in an operation and inside a received value alike: two strings can
never name one key. The reserved keys `__proto__`, `constructor` and
`prototype` stay rejected.

The public iteration order of a map is ascending key order (numeric for numbers
and bigints, code-unit order for strings, `false` before `true`). It is a pure
projection of the registers, so receive order cannot change it. The key schema
enters the layout fingerprint as the kind `map:<key schema>`, so peers older
than version 13 reject documents that declare a map. A map cannot be constant,
frozen, or the root of a document. No operation kind or envelope is added:
relays and stores see ordinary rows.

The ProseMirror and Lexical bindings share an editor-local history plugin.
History stacks and grouping metadata never travel over the wire. Undo/redo emit
ordinary kind 3 and kind 5 operations in one atomic transaction per group:
inserted entries are deleted by ID, deleted entries are restored with fresh IDs
after their original tombstones, and an attribute is reverted only while its
current stamp still belongs to the local edit being undone. Later remote
attribute writes are preserved. Older local history groups follow the fresh
entry IDs and attribute stamps created by undo/redo. Structural removal uses
the existing reserved editor attributes, so hiding a block also hides remote
text inside it. These operations use the existing payload version and require
no new message kinds or protocol negotiation.

Root `id`, `kind` and `generation` are managed metadata. Version changes are
reserved for compatible registered migrations. Roots must be objects with the
expected identity and kind. A root is a node without a parent, and every root
carries this metadata, the current one or one that a restore replaced: a
migration written for a replaced root is accepted, and changes nothing visible,
on a replica that still holds that root as on one that does not. Replacing a
parent or entry value does not reattach edits addressed to its old child;
cached public views of detached children become invalid.

Definitions compile field codecs, numeric slots, value checks and detached
copies once. Rejected local values do not advance the clock or journal. Remote
preflight validates affected values and graph references without cloning the
whole document for ordinary edits. Schema field order, float32 normalization,
constant, frozen and rich-text annotations must agree on all replicas.

### Schema migrations

Each row names its author's layout. The definition retains every published
schema and runs the migration callbacks locally on detached values. Even when
skipping versions, the reader validates and normalizes the result of each step
before passing it to the next callback. A callback returns the fields it wants
to replace. Pulsify manages `id`, `kind`, `version` and `generation` on every
root, including a record. They never participate as application keys.

A root field keeps its CRDT identities across a step if the callback leaves it
alone and the new layout **widens** the old one. This is a structural check,
independent of which values happen to be present.

- Existing members, elements, tuple positions and variants must widen
  recursively. Objects can gain optional members. A required value can become
  optional. Tagged unions can gain tags and untagged unions can append
  alternatives. Field order and history annotations do not affect widening.
- Kinds, literal values, map key types, tuple length, text and counter roles,
  tree roles, discriminants and locks must agree. For example, dropping a
  nested member, changing a number to a counter, or freezing or thawing a
  subtree requires a rebuild. A migration cannot remove a constant lock from
  a retained value. A frozen value can be replaced as a whole.
- Each record key uses the record's element layout. A tagged root uses its
  creation variant. A retired root field keeps its last layout and epoch for
  comparison if it returns. A nested member removed in a rebuild disappears.

A field's *epoch* counts non-widening transitions in its schema chain. When
the epoch changes, the migration captures the whole root field in the new
layout, even if its value is unchanged. Rows and states compare epochs first,
then stamps within an epoch. A concurrent migration can win the entire field.
**Concurrent edits by older versions anywhere under that field are lost**,
even on a sibling of the changed member. Other root fields are unaffected.
When a rebuild preserves rich text, a following row restores attributes and
deletions using the new character IDs. A reader between the two rows can see
the intermediate text.

**Pulsify 20 compatibility.** Pulsify 21 reads history written by Pulsify 20.
Convergence is guaranteed only if no Pulsify 20 client writes after a schema
migration. Pulsify 20 could advance the version without capturing unchanged
fields. A version-only row can retain a compatible declared value without
giving it a new write stamp. An unstamped value still belongs to the creation
schema when a later step retires it. Subsequent 20 edits can depend on old
identities that a rebuild replaces, and old rows lack allocation declarations.
Upgrade every client before migrating. Pulsify 21 also changes the transport.

Published migration chains are append-only: once a step has been used, never
replace, remove or reorder it, or change its historical schema or transformation.
Corrections require a new version, including corrections that keep the same
schema. A document already at a version does not rerun earlier callbacks when
application code changes. Layout fingerprints do not identify migration behavior
and cannot detect a rewritten callback that keeps the same schema.

## Bounds, encoding and lifecycle

| Bound | Value |
| --- | --- |
| Frame bytes | 8 MiB |
| Operation payload per row | 1 MiB |
| Rows per message | 4096 |
| Vector entries | 1024 |
| Public input nesting | 32 levels |
| In-memory journal rows | 100,000 |
| In-memory received/cached bytes plus estimated row metadata | 64 MiB |

Local commits retain detached native operation values. Encoding occurs only
when an export requests a row's bytes; later exports reuse the cache and the
native patch reference is released. Row count and metadata capacity are
checked before local commit. Encoded patch and cached-history limits are
checked at export. An oversized patch can remain usable locally while its
export fails with `LIMIT_EXCEEDED`. These bounds are not a process RSS limit.

Frames have size and complete-consumption checks. Generated schema checks
validate application values and operation consistency; envelope decoding uses
codec directly without a separate recursive envelope-validation traversal.
The common scalar-write codec has a specialized path that preserves exactly
the same bytes as its declared schema. Uncommon operations use the compiled
schema codec.

Outgoing rows are chunked near 2 MiB, within the per-message row limit and the
Rust relay's 300,000-node structural budget. The chunker reserves room for the
largest vector and frame metadata. A relay forwards an upload in the envelope
of each receiver: one frame when it fits, else these chunks in order, each an
`update` (request ID 0) with the committed vector (`encodeBroadcastFrames`).
A grouped upload just under 8 MiB can take several envelope 1 frames, since
envelope 1 spells out every row. Rows a relay has stored reach the document's
other sessions even when sending to one of them, the uploader included, fails. Transport cancellation rejects unfinished
initialization and removes listeners. A connected client retries a lost
transport with backoff; every reconnection starts a fresh session that assumes
nothing about the peer: a connect with the local vector, then uploads of every
row the peer does not acknowledge, from retained journal history. Peers must
therefore accept repeated connects, on new sessions and within one (liveness
probes), and exact retransmissions, which the idempotent journal guarantees.
Applications must plan retention and compaction before reaching
history bounds; silently dropping rows required by offline replicas is not
supported.

## Optional grouped transport (envelope 2, payload 3)

Envelope 1 remains the default. Envelope 2 carries
one homogeneous, lossless run in a sync, syncBack or update message:

```text
2, 3, kind, docId:string, requestId:uint,
[found:boolean, complete:boolean only for kind 2], vv:vector,
sid:uint, clockStart:uint, count:uint, lamportStart:uint,
schema:string, target:string, fieldTag:uint, field:string|uint,
layout:uint, externalDependencies:vector,
count × length-prefixed original value bytes
```

Strings, integers, booleans, vectors and binary lengths use the same codec
primitives as envelope 1. Run integers use canonical varints; header strings use
strict UTF-8. Count is 2–4096. Each original row has span 1, clock `clockStart+i`,
Lamport `lamportStart+i`, the same target/field/layout/schema and no value markers.
Its dependencies are the external vector plus `(sid, clockStart+i)` whenever that
clock is greater than 1. The external vector cannot contain `sid`.

Reconstruction writes the canonical payload-3 single-put header followed by the
original value bytes and the two empty marker arrays. It preserves every row
identity, dependency vector and payload byte. A partial frontier can select a
suffix; forwarding preserves the raw values, without decoding/re-encoding them.
Rust expands runs into ordinary opaque rows without an application schema.
Storage ingress uses the same decoder and persists the original rows; its schema
and one-call append contract are unchanged. Expansion does add header construction
at storage/envelope boundaries, without reading any document.

The current native producer groups only string/float64 object-field writes in a
single-version typed document. Managed fields, constants, rich text, migrations,
container changes and mixed runs use envelope 1. A new contiguous, causally ready
run validates its shared context once and **every** value before the journal
advances. Only the final LWW write needs application; all intermediate rows remain
independently queryable and replayable. Duplicates, overlaps, gaps and pending
history use the general row path, including its atomic preflight.

Frame, row, vector and expanded structure/byte limits apply before allocating
individual rows. The journal charges expanded history plus its owned frame once;
materializing exact row bytes later does not charge again. Decoded run rows are
immutable and expose detached operation bytes/dependency vectors to callers.

### Capability boundary

`exportPulseUpdates(pulse, remoteVV, {peerVersion: 2})` and
`applyPulseUpdates(pulse, frames)` are the public exchange path also used by
Connection. Omit `peerVersion` for an unknown endpoint: output remains v1.
In-process peers can consult `SUPPORTED_PROTOCOL_VERSIONS`; a custom connector
sets `ConnectorSession.protocolVersion` only after establishing endpoint support.

The current memory connector knows its PulseRelay's capability. The reference
relay's `open(send, {protocolVersion: 2})` declares a supporting session; its default
is 1. Each recipient receives its declared format, including old subscribers.

WebSocket stays v1, with **no subprotocol offer**, by default. For a known upgraded
server, opt in with `createWebSocketConnector(url, undefined, {protocolVersion: 2})`.
It offers `pulsify-v2`/`pulsify-v1` and uses v2 only if the socket selected
`pulsify-v2`. This explicit endpoint opt-in matters: some Bun servers automatically
select the first offered subprotocol even when the application does not understand
it. The example server and client explicitly configure both ends. A peer must
never infer application capability solely from such an automatic selection.

## Optional state deltas (envelope 3)

Envelope 3 is an explicitly negotiated transport view; operation payload version
remains 3. It does **not** replace the exact append-only database journal.
`SUPPORTED_PROTOCOL_VERSIONS` is `[1, 2, 3, 4]`; 4 adds the compact write below to
the state behavior. Unknown peers still receive envelope 1.
A known upgraded WebSocket server may opt into `protocolVersion: 3` and select
`pulsify-v3`; the client also offers v2/v1. Never infer this capability from a
successful socket opening. The Rust relay currently supports exact envelopes
1/2 and rejects 3; use a v1/v2 session with it.

The initial implementation condenses homogeneous runs of at least 32 overwritten
string/float64 object registers. Actor clocks, Lamport progression, schema,
target, field, layout and external dependencies must agree throughout the run.
Constants, rich text, arrays, container replacements and definitions with
migration history keep exact operations. Small changes also keep exact rows.
The local journal maintains its latest native scalar tail incrementally, so
exporting this common case does not scan the overwritten transactions.

All following fields use the scalar encodings above, in this exact order:

```text
protocolVersion:uint = 3
operationsVersion:uint = 3
kind:uint = 1 | 2 | 4
docId:string
requestId:uint
vv:vector

kind 1: historyOnly:boolean
kind 2: found:boolean, complete:boolean, delta:stateDelta
kind 4: delta:stateDelta

stateDelta:
  sid:uint, clock:uint, count:uint, lamport:uint
  schema:string, target:string, field:fieldRef, layout:uint
  external:vector
  data:bytes  // final register value, encoded by its compiled codec layout
```

The covered actor range is `[clock, clock + count)`; `lamport` belongs to its
first transaction. The final original row is reconstructed exactly and retained;
intermediate overwritten values are absent at the receiver. No synthetic row
pretends to span their history. Frames are canonical, bounded, schema-checked,
and require the prior causal base. Missing bases fail with
`HISTORY_UNAVAILABLE`; ordered delivery or a new synchronization is required.
Overlapping state and later exact history must agree on the run metadata and
known winner. Hidden historical values are not validated by receiving their
final state; they remain available for audit in the authoritative exact journal.

`getPulseVersions(pulse)` distinguishes `state` (causally covered applied state)
from `history` (contiguous physically retained per-actor operation prefixes).
The latter is a physical inventory and need not be causally closed across
actors when pending rows exist. Local edits depend on **state**, preserving
causality after condensation. Exact exports that would cross a state-only hole
fail with `HISTORY_UNAVAILABLE`, rather than advertise absent operations.

`exportPulseUpdates(pulse, vv, {peerVersion: 3})` may select state deltas.
`{mode: "history"}` always requires exact rows. Connection uploads always use
this exact mode (envelopes 1/2), even in a v3 session. The relay and every
`appendEncoded` database adapter reject state-only uploads. The relay can
condense retained grouped runs during v3 initial downloads; broadcasts remain
exact. Plain rows recovered from storage, or a mixed initial upload containing
creation plus edits, currently retain the exact fallback: the opaque relay does
not guess a schema from their binary payloads.

Call `recoverPulseHistory(pulse)` to request omitted rows from connected sources.
A v3 connect with `historyOnly = true` uses the physical history vector and
receives exact rows. Recovery succeeds only when physical history covers the
state vector captured at its start; missing/lost sources produce an explicit
error. Connecting to an older endpoint automatically requests the physical
vector to backfill first. A partial client cannot seed a new authoritative
server without first obtaining the missing exact history.

`decodeMessage` preserves state ownership internally: use `applyPulseUpdates`
(or re-encode the same message with `peerVersion: 3`), rather than copying its
`rows` array. Its empty row array represents state coverage, not an empty exact
journal. Storage callers should use `rowsFromFrame`/`appendEncoded`, which reject
this distinction safely. Database schemas and queries remain unchanged.

## Optional compact writes (envelope 4)

Envelope 4 carries **one** scalar register write between two pulses of the same
document, for example a live edit exchanged with
`exportPulseUpdates(pulse, vv, {peerVersion: 4})` and `applyPulseUpdates`. It is
a transport view like envelope 3: the receiver rebuilds the exact original row,
byte for byte, so journals, storage and later exports are unchanged. Relays,
`decodeMessage`, database adapters and the Rust crate reject it as an unsupported
version; connector sessions stay on envelopes 1 to 3.

```text
protocolVersion:uint = 4
operationsVersion:uint = 3
flags:uint                 // 1 request, 2 vector, 4 external, 8 named, 16 integer
docId:string
[requestId:uint]           // flag 1; zero otherwise
sid:uint, clock:uint
lamportOffset:uint         // lamport - clock
[external:vector]          // flag 4; empty otherwise
[vv:vector]                // flag 2
targetActor:uint           // 0 = sid, i = external[i - 1].sid
targetClock:uint, targetSerial:uint
field:uint | string        // string with flag 8
value                      // uint with flag 16, else the original value bytes to the end of the frame
```

The frame is always an update (kind 4) with one row of span 1. What it leaves
out is derived:

- **Dependencies** are `external` plus `(sid, clock)` when `clock > 1`, as in
  envelope 2.
- **The sender vector** is `external` plus `(sid, clock + 1)` unless flag 2
  carries a different one.
- **The target** is the node ID `actor:clock:serial`. Its creator is always the
  writer or one of its external dependencies, since a write must causally cover
  its target.
- **Schema identity and value layout** are those of the row that created the
  target. Only documents with a single schema version produce this envelope, and
  every row of such a document carries the same identity, which a receiver
  verified when it applied the creating row. The receiver therefore uses its own
  identity and the layout of the addressed field.
- **The value** with flag 16 is a non-negative safe integer whose original
  bytes are its little-endian float64. This is a rule on bytes, not on types:
  any eight value bytes that read as such an integer use it.

Producers use it for a lone string or float64 object-field write, the same
fields as envelopes 2 and 3, when exactly one row is missing and no state
summary is pending. Everything else keeps the earlier envelopes, including
`{mode: "history"}` exports. A receiver that does not hold the target fails with
`HISTORY_UNAVAILABLE`; one whose definition has a migration history, or whose
field is not a plain scalar, fails with `INCOMPATIBLE_DOCUMENT`. Re-export with
`peerVersion: 3` for such a peer.

Frames are canonical: integers are minimal varints, unknown flags, an empty
flagged vector, a zero flagged request ID, a flagged vector equal to the derived
one and an unflagged integer value are rejected, as are trailing bytes. The
frame, vector and expanded payload bounds of envelope 2 apply.

## Optional compact plain writes (envelope 5)

Envelope 5 extends envelope 4 with two flags so lone plain writes (operation
kind 7) and lone writes immediately preceded by a compacted gap travel in the
same compact frame layout while still decoding back to exact rows byte for byte.
Like envelope 4, it is client-only between pulses of the same document; relays,
stores, `Connection`, cloud servers and the Rust crate stay on envelopes 1 to 3
and reject it as `UNSUPPORTED_VERSION`.

```text
protocolVersion:uint = 5
operationsVersion:uint = 3
flags:uint                 // envelope 4 flags (1..16) | 32 LAST | 64 GAP
docId:string
[requestId:uint]           // flag 1
sid:uint, clock:uint
lamportOffset:uint         // lamport - clock
[skipped:uint]             // flag 64; 1 <= skipped < clock
[external:vector]          // flag 4
[vv:vector]                // flag 2
targetActor:uint
targetClock:uint, targetSerial:uint
field:uint | string        // string with flag 8
value                      // uint with flag 16, else raw value bytes
```

- At least one of `LAST` (32) or `GAP` (64) must be set; otherwise envelope 4
  is used.
- `LAST` rebuilds operation kind 7 (last-value scalar write) instead of kind 1
  and is rejected on `versioned()` fields (`INCOMPATIBLE_DOCUMENT`).
- `GAP` prepends a canonical gap row `(sid, clock - skipped, span = skipped)`
  before the scalar row. When the sender holds a straddling prefix row, only
  the uncovered suffix `[max(vv[sid], 1), clock)` is encoded as `skipped`.
- If a row is neither a native patch nor a `ScalarRun` entry, the encoder
  parses the row payload and uses envelope 5 only when re-encoding matches the
  original row bytes byte for byte.
- When a `LAST` frame arrives on a state-loaded receiver whose target node is
  absent and covered by state coverage (dead), the receiver validates the value
  bytes and causal base, advances its vector, state coverage and Lamport clock,
  and never fabricates a row at `(sid, clock)`.

## Optional lossless row batches (envelope 6)

Envelope 6 is a lossless, **schema-free** batch of exact rows between pulses.
Every decoded row is reconstructed byte for byte (exact `operations`, `span`,
`dependencies`, `sid`, `clock`). Relays, stores, `Connection` and the Rust
crate reject byte 6 as `UNSUPPORTED_VERSION`.

```text
protocolVersion:uint = 6
operationsVersion:uint = 3
flags:uint                 // 1 requestId, 2 non-empty vv, 4 kind=3
docId:string
[requestId:uint]           // flag 1
[vv:vector]                // flag 2
body                       // shared with envelope 7 history section
```

The batch body carries:

- **Tables**: actor table (`sid >= 65536`), schema fingerprint table, field
  name table, and node/entry ID table (structured `actor:clock:serial` or raw
  string, including non-ASCII).
- **Actor runs**: rows grouped by actor with implied consecutive clocks and
  ZigZag-encoded Lamport deltas.
- **Relative dependencies**: encoded relative to the same actor's previous row
  in the run (no change, actor-clock step, or explicit diff).
- **Four row modes**: `GAP` (canonical or custom gap row), `STRUCT_SINGLE`
  (single parsed operation with table references and float64 integer
  compression), `STRUCT_MULTI` (multi-op transaction), and `RAW` (exact payload
  bytes fallback for any payload not represented structurally, including
  non-canonical varints or unknown op shapes).

Expanded row count and byte limits are checked before allocation. Oversized
batches are split into independent envelope 6 frames (`encodeBatchFrames`).

## Optional state snapshots and deltas (envelope 7)

Envelope 7 carries current CRDT state plus compact exact history for
`versioned()` fields and text (`plainText()` / `richText()`). It is used for
full exports (`vv = []`) and partial state deltas (`baseVV`) between Pulsify 21
pulses (`peerVersion: 7`). Relays, stores, `Connection` and the Rust crate stay
on envelopes 1 to 3 and reject byte 7 as `UNSUPPORTED_VERSION`.

```text
protocolVersion:uint = 7
operationsVersion:uint = 3
flags:uint                 // 1 BASE, 2 HISTORY, 4 MISSING, 8 ROOT, 128 CHUNK
docId:string
vv:vector                  // sender version vector
[baseVV:vector]            // flag 1: causal base of a partial state
lamport:uint               // sender Lamport clock
stateSection:bytes         // actor table + root metadata + node tree (sentinel-terminated)
[missingHistory]           // flag 4: count + (sid, start, length) half-open ranges
[historyBody]              // flag 2: envelope 6 batch body of versioned/text rows
```

- **Header without schema**: `protocolVersion`, `operationsVersion`, `flags`,
  `docId`, `vv`, optional `baseVV`, `lamport`, and `stateSection` length are
  readable without loading the document schema.
- **State section**: encodes live objects (slot-indexed or named keys, counter
  actor keys), arrays and text (entries, moves, tombstones as ID runs without
  deleted content, rich-text marks including deleted structural anchors), and
  optional creation `wireLayout` provenance when an object's creation layout
  differs from its current migrated layout. The creation layout identifies
  the original variant and decodes numeric field slots. Partial states omit
  unchanged subtrees and covered tombstones.
- **Typing**: a row is typed by its author's schema at its target's place, and
  what it builds is retyped as a migration retypes. The place is the chain of
  parent keys from the root to the target, which never changes and which a
  state carries: every replica finds the same layout, whatever its own schema
  version, whenever the row arrives, and whether or not the target is still
  attached. So a value creates the same nodes, in the same order, on every
  replica that holds its target. Validation checks (tuple cardinality, plain
  text, map keys, constants) use that layout too. What a state of another
  schema version brings is retyped the same way when it is joined. A union
  uses its tag or, for compatible untagged layouts, its absolute
  alternative index through optional wrappers. This preserves the variant
  even if edits have emptied a container. Across incompatible layouts the
  reader resolves the value again. State carries each node's layout.
- **Cold load and join**: receivers construct `CoreNode`s directly without
  replaying superseded plain edits and merge concurrent states by node and
  entry identity. Root fields compare epochs before stamps. Other registers
  keep the greater stamp. Sequences take the union of entries, tombstones and
  moves.
- **Causal base**: a partial state whose `baseVV` the receiver does not cover
  is rejected with `HISTORY_UNAVAILABLE` (there is no pending state queue).
  Pending rows covered by an incoming state are validated via `CoreModel.validate`
  with effects suppressed; history rows are retained and plain rows are dropped.
- **Dead nodes**: any node ID whose `(sid, clock)` lies within the replica's
  state coverage and is absent from `model.index` is treated as dead. Late
  operations on dead targets advance the Lamport clock without visible effect,
  and keep the serials they would have allocated, so that the later operations
  of their transaction get the IDs their author gave them. Without the target,
  a replica uses a typed value's encoded layout when available in a legacy
  row, otherwise it counts untyped nodes. Where the target's layout changes
  the untyped count (a counter creates a node, a frozen or literal value
  none) and a later operation of the
  transaction allocates, the author declares the actual count with a kind 14
  right after the operation, at most `2^32`. Rows that need no declaration keep
  their bytes. On a live target, a declared count that differs from the
  operation's allocation is `INVALID_MESSAGE`; on a dead target, it replaces the
  untyped count. A kind 14 that follows no operation, or another kind 14, is
  `INVALID_MESSAGE`, and a Pulsify 20 decoder rejects the whole row. *Accepted trade-off*: below state coverage, a state-loaded replica cannot
  distinguish a previously deleted node from a covered ID that never existed.
  Outside state coverage and on full-history replicas, validation is unchanged.
- **Exact history and completeness**: each row's history status is decided once
  at ingest from the row and the author's schema (`versioned()` fields, text,
  migrations, restores, and conservatively unknown/dead targets). The layout
  of a target is its author's, found as for typing; when the target is unknown
  or dead, or has no layout in the schema of an author on another version, the
  row is kept, except for replaceable last-value writes. The reader also
  keeps available prerequisites for fields the latest schema makes versioned.
  This cannot recover previously compacted rows or guarantee a past before
  versioning began. History-section rows are checked for
  their framing on load, and validated like any row when a checkout, a
  `snapshotPulse({ at })` or a rebuild replays them. If the sender
  has versioned-history holes (for example after envelope 3 condensation),
  `FLAG_MISSING` propagates those intervals so the receiver reports
  `HISTORY_UNAVAILABLE` until exact rows are recovered (`recoverPulseHistory`).
- **Non-versioned containers**: non-versioned arrays, records, maps and trees
  keep their current state and identities across state exchanges, not a
  guaranteed past. Exporting to `peerVersion < 7` when a replica holds
  state-only coverage for the requested range fails with `HISTORY_UNAVAILABLE`.
- **Chunking and budget**: states larger than 8 MiB (up to the 64 MiB log
  budget) are split into 4 MiB chunk frames (`flags = 128`, random transfer ID,
  chunk index, chunk count, total bytes, digest string of the whole frame,
  slice) and reassembled before decoding. A receiver refuses a chunk that would
  hold more than the total, checks the digest after assembly, and drops the
  transfer on any error. The log charges a state's frame bytes, replacing the
  charge of the state it already holds. A state its log already covers changes
  neither the model nor the charge: only the history rows the log lacks are
  kept, so the result does not depend on which state arrived first.

### Protocol negotiation

`SUPPORTED_PROTOCOL_VERSIONS` is `[1, 2, 3, 4, 5, 6, 7]`. Relays, stores and
`Connection` negotiate up to `3`. Between pulses (`exportPulseUpdates`):

- `peerVersion: 7` selects envelope 5 for an eligible lone write, envelope 6
  for small exact batches or versioned incremental runs (with envelope 3 when
  condensing long scalar runs), and envelope 7 for full exports, state-backed
  ranges, and larger plain/mixed incremental updates.
- `peerVersion: 4`, `5`, and `6` keep their explicit meanings when requested,
  and `{ mode: "history" }` always exports exact rows (envelopes 1, 2, or 6).

## Permanent deletion (Pulsify 14)

Permanent deletion belongs to a store's document lifecycle, outside CRDT values.
A durable prefix tombstone excludes a document and every slash-separated descendant,
including IDs first uploaded after deletion. The ID cannot be reused. A connect
or upload to such an ID returns the existing kind-6 `NOT_FOUND` error, not a
kind-2 `found:false` response. No new binary envelope or operation encoding is
required. Ordinary absent documents still have empty vectors and can be created.

A client may persist a deletion marker only on an authoritative deletion signal
(`Connector.authoritativeDeletions`), never from its locally inferred `NOT_FOUND`
after all connectors reported absence. It stops synchronization and mutation,
preserves local recovery data and excludes deleted handles from normal reference
resolution. A dangling parent reference remains a valid CRDT value. Tombstones
must survive storage cleanup, and backups restoring older state can undo deletion.
