# Apartment model from PDF plans
`build.py` builds the isometric model the app shows on the apartment plans page:
walls from the architecture plan's wall hatching (vector layer, raster fallback), and the electrical / plumbing
layers as the line-art those plans add on top of the architecture plan (vector diff), saved as transparent images
laid on the floor. Plans are assumed to be at 1:50.

    python3 -c "import sys;sys.path.insert(0,'setup/iso');from build import build2;import json;M,a=build2('arch.pdf',['elec.pdf'],'plmb.pdf');json.dump(M,open('m.json','w'))"

Import the JSON in the app: "דירות – פרטים" › apartment › "ייבוא מודל", or several at once as {"models":{"<apt>":model}}.
No plans or models are kept in this repository.
