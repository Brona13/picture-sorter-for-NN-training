import { api, ChainNode } from "../api";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const name = (id: string) => (id.includes(":") ? `${id.startsWith("crop:") ? "Picture edits" : id.startsWith("dedup:") ? "Dedup" : id} ${id.split(":")[1]}` : id);

/**
 * Right-panel section of a Classifier that is fed through a Dedup box standing behind a Picture edits box (the pictures come
 * out of the crop, then the Dedup box): the Classifier works on the cut-out the crop makes (the default) or on the whole
 * picture. Nothing shows for a Classifier without such a box.
 */
export default function PictureSourceSection({ camera, roi, onChanged, onError }: { camera: string; roi: ChainNode; onChanged: () => void; onError: (message: string) => void }) {
  const through = roi.through;
  if (!through || !roi.ref) return null;
  const feature = roi.ref;
  const choose = async (whole: boolean) => {
    try {
      await api.setRoiWhole(camera, feature, whole);
      onChanged();
    } catch (e) {
      onError(msg(e));
    }
  };
  return (
    <div className="chain-region">
      <h3>Picture</h3>
      <fieldset>
        <legend>The Classifier shows and compares</legend>
        <label>
          <input type="radio" name={`source-${roi.id}`} checked={!through.whole} onChange={() => void choose(false)} /> only the cut-out of {name(through.box)} (through {name(through.via)})
        </label>
        <label>
          <input type="radio" name={`source-${roi.id}`} checked={through.whole} onChange={() => void choose(true)} /> the whole picture
        </label>
      </fieldset>
    </div>
  );
}
