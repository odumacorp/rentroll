import fs from './fs'
// Reads the multipart FormData the demo fetch layer attaches to the request.
function multer(opts: any) {
  return {
    array: (field: string, max: number) => async (req: any, _res: any, next: any) => {
      try {
        const out: any[] = []
        for (const f of (req.formData?.getAll(field) ?? []) as File[]) {
          if (out.length >= max || typeof f === 'string') break
          let keep = true
          opts.fileFilter?.(req, { mimetype: f.type }, (_e: any, ok: boolean) => { keep = ok })
          if (!keep || f.size > opts.limits.fileSize) continue
          let filename = ''
          opts.storage.filename(req, { mimetype: f.type }, (_e: any, n: string) => { filename = n })
          fs.writeFileSync(filename, new Uint8Array(await f.arrayBuffer()))
          out.push({ filename, mimetype: f.type, size: f.size })
        }
        req.files = out
        next()
      } catch (e) { next(e) }
    },
  }
}
multer.diskStorage = (o: any) => o
export default multer
