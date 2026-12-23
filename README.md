<picture><source media="(prefers-color-scheme: dark)" srcset="logo/logo-on-dark.svg"><img src="logo/logo-on-light.svg" alt="Browser PIV" height="64"></picture>

# Browser PIV

Particle image velocimetry (PIV) software that runs in a web browser. The algorithms are based on
[PIVlab](https://github.com/Shrediquette/PIVlab) by William Thielicke. Images are processed on the
computer of the user and are not uploaded.

Developed by Norizham A Razak, School of Aerospace Engineering, Universiti Sains Malaysia (USM). The name, description and developer shown on the page are set in `js/about.js`.

## Workflow

The menu bar follows PIVlab. Entries marked as planned are not available yet.

The experiment planner in the **Analysis** menu suggests the measurement mode, times and settings before recording.

1. **File:** select the measurement mode (dual frame dual pulse, single frame dual pulse or streak velocimetry), load TIFF, PNG, JPEG or BMP images, export results and journal figures, save and load sessions.
2. **Image settings:** check the image quality, enhance the images, define a region of interest and draw masks.
3. **Analysis:** select one to four passes with decreasing interrogation areas, or the ensemble correlation of all frames, and start the analysis.
4. **Validation:** reject outliers and interpolate missing vectors.
5. **Spatial calibration:** mark a known distance and enter the time step in milliseconds or the frame rate in frames per second. Results are then in SI (International System of Units) units.
6. **Plot:** select the displayed parameter, time average, streamlines and appearance.
7. **Extractions** and **Statistics:** read values along a poly-line or inside an area, and view the histogram.
8. **Synthetic particle image generation:** create test images with a known flow.

## Accuracy

Results were compared with the original PIVlab code, executed in GNU Octave with the same settings
(64, 32 and 16 px windows, no image enhancement). The table lists the vector difference in pixels.

| Image pair | Vectors | Median | 99th percentile |
|---|---|---|---|
| PIVlab vortex street, 1024 x 765 px | 11 938 | 0.00003 | 0.0004 |
| PIVlab jet, 1392 x 1040 px | 22 238 | 0.0003 | 0.013 |
| PIVlab vortex street, ensemble of two pairs | 11 910 | 0.00001 | 0.0002 |

The ensemble comparison uses one predictor per pass, placed at the vector positions of the previous pass.

Synthetic images with known displacement are part of the test program:

```
node tests/run-tests.js
```

Image sets with known motion (720 x 540 px, shear flow and jet) were used for the single image modes. Both are part of the test program.

| Mode | Quantity | Error (px) |
|---|---|---|
| Single frame, dual pulse, 48 px area | Root mean square error of the vectors | about 0.1 |
| Streak velocimetry, paths of 16 to 32 px | Median error of the path length | below 0.3 |

## Run locally

No build step is needed. Start any static web server in this folder and open the address shown:

```
npx http-server
```

## Files

| Path | Content |
|---|---|
| `index.html`, `style.css` | Page |
| `js/piv-core.js` | Analysis engine, also usable in Node.js |
| `js/piv-worker.js` | Background thread for the analysis |
| `js/images.js` | Image decoding |
| `js/planner.js` | Experiment planner |
| `js/session.js` | Session files |
| `js/figure.js` | SVG and PNG figures |
| `js/matfile.js` | MATLAB files |
| `js/app.js` | User interface |
| `logo/` | Logo, page icon and browser tab icon |
| `docs/pivlab-features.md` | Feature comparison with PIVlab |

## Citation

Published results should cite the PIVlab papers:

- Thielicke, W. and Sonntag, R. (2021). Particle Image Velocimetry for MATLAB: Accuracy and enhanced algorithms in PIVlab. *Journal of Open Research Software*, 9(1), 12. https://doi.org/10.5334/jors.334
- Thielicke, W. and Stamhuis, E. J. (2014). PIVlab: Towards User-friendly, Affordable and Accurate Digital Particle Image Velocimetry in MATLAB. *Journal of Open Research Software*, 2(1), e30. https://doi.org/10.5334/jors.bl

Licenses of the reused code are listed in `THIRD_PARTY_NOTICES.md`.
