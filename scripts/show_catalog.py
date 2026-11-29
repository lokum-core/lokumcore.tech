import json
import pathlib

p = pathlib.Path(__file__).resolve().parent.parent / "data/model_catalog.json"
d = json.loads(p.read_text(encoding="utf-8"))
print(f"{'id':50s} {'quant':8s} {'gib':>6s} {'params':>6s} {'L':>3s} {'kvdim':>6s}  tier     sha")
for m in d["models"]:
    print(
        f"{m['id'][:50]:50s} {str(m['quant']):8s} {str(m['file_gib']):>6s} "
        f"{str(m['params_b']):>6s} {str(m['layers']):>3s} {str(m['kv_dim']):>6s}  "
        f"{m['tier']:8s} {str(m['sha256'])[:10]}"
    )
print("toplam:", len(d["models"]))
