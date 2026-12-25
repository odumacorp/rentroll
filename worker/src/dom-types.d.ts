// The browser demo's Express look-alike (shared with this Worker) mentions BlobPart, a DOM type the Workers type set does not define.
type BlobPart = ArrayBuffer | ArrayBufferView | Blob | string
