# Algebra tools (design, 2026-12-05)

## Why

On 2026-12-04 Jarvis solved 2x² − 5x − 3 = 0 with the old numeric `solve_equation` and then made up a limitation. That false limitation was the token-cap nudge, fixed in ad008f1. The owner still wanted real algebra: exact roots, the method, the steps and a check, so that Jarvis explains maths from tool output and not from his head. On 2026-12-05 he explained x³ − 2x − 5 = 0 as having a root "between 1 and 2". It is 2.09.

## Decided with the owner

- Engine: **mathjs** (npm, v15.3.0, Apache-2.0). It runs inside Jarvis with no Python and no process start per call. SymPy is deferred to the calculus work.
- Approaches considered: mathjs plus textbook methods written on top (chosen); SymPy as a Python sidecar (stronger, but adds a runtime and about 1 s per call); nerdamer or algebrite (less maintained, weaker solvers).

## What was built

- `src/core/brain/algebra.js` is the engine. It returns plain objects: the answer, `methods`, `steps` and `checks`.
- Tools in the `math` group (`src/core/tools/skills.js`). Context stays small: one tool upgraded and two added.
  - `solve_equation` (upgraded, same name): one equation or inequality in one variable. Polynomials get exact roots (fractions, square roots, complex numbers) with the method, the steps and a check. Anything else falls back to the old numeric scan, labelled approximate and checked.
  - `solve_system` (new): linear systems by Gauss-Jordan elimination on exact fractions. It reports no solution, or infinitely many in terms of t.
  - `simplify_expression` (new): simplify, expand or factor. The result is checked against the input at three points.
- Every answer carries a check by substitution: exact fractions for rational roots, and the size of left minus right for the others. A failed check prints "CHECK FAILED: do not trust this answer."
- Edge cases said plainly: no real roots (the complex roots are given), repeated roots (with multiplicity), a leading coefficient of 0 (a note, then the lower degree), no solution, infinitely many, malformed input (an error naming the input), more than one unknown (an error pointing to `solve_system`).
- Approximate answers say so: "≈" and "approximate" in the method. That covers cubics and higher with no rational root, coefficients like √2 or π, and non-polynomials.
- `math` group triggers also catch written algebra ("expand (x+1)^2", "2x + y = 1", "inequality").
- Not changed: the guest and remote allowlists in `tools/registry.js`. The new tools stay denied there until the owner says otherwise, because that is a privacy-role change.

## Methods and sources

| Method | Used for | Source |
|---|---|---|
| Quadratic formula, discriminant, completing the square, factoring | degree 2 | OpenStax *College Algebra 2e*, 2.5 Quadratic Equations (https://openstax.org/books/college-algebra-2e/pages/2-5-quadratic-equations); the discriminant b² − 4ac and complex roots when it is negative: OpenStax *Intermediate Algebra 2e*, ch. 9 key terms |
| Rational Zero Theorem and synthetic division | rational roots of any degree | OpenStax *College Algebra 2e*, 5.5 Zeros of Polynomial Functions (mirrored at https://math.libretexts.org/Workbench/College_Algebra_2e_(OpenStax)/05%3A_Polynomial_and_Rational_Functions/5.06%3A_Zeros_of_Polynomial_Functions) |
| Cubic leftovers | numeric roots of a cubic with no rational root | mathjs `polynomialRoot` (https://mathjs.org/docs/reference/functions/polynomialRoot.html), which handles degree 3 at most |
| Durand-Kerner iteration | numeric roots of degree 4 or more with no rational root | Kerner, I. O. (1966), *Numerische Mathematik* 8, 290–294. I did not open the paper; the method is standard and every root it gives is checked by substitution. NumPy uses companion-matrix eigenvalues instead (numpy.roots docs). I tried mathjs `eigs` on a companion matrix and it failed to converge on x⁴ − 16, so it is not used. |
| Critical points and a sign chart (one test point per interval) | polynomial inequalities | OpenStax *Intermediate Algebra 2e*, 9.8 Solve Quadratic Inequalities (https://openstax.org/books/intermediate-algebra-2e/pages/9-8-solve-quadratic-inequalities). Search snippets showed only its introduction; the test-point procedure is confirmed by a Saylor text and a Fiveable guide, which agree. |
| Gaussian / Gauss-Jordan elimination; inconsistent and dependent systems | linear systems | OpenStax *College Algebra 2e*, 7.6 Solving Systems with Gaussian Elimination (https://openstax.org/books/college-algebra-2e/pages/7-6-solving-systems-with-gaussian-elimination) |
| Simplify; expand via `rationalize` | expressions | mathjs algebra docs (https://mathjs.org/docs/expressions/algebra.html, https://mathjs.org/docs/reference/functions/rationalize.html) |

No two sources disagreed.

## Limits (known, not hidden)

- Factoring is over the rationals: x² − 2 stays as it is.
- Inequalities: polynomial only. A chain such as 1 < x < 3 must be split into two.
- Systems: linear only. A non-linear equation gives an error that names it.
- Exact coefficients come from mathjs `rationalize` (floating point), turned back into fractions by `fraction.js`. A denominator above 10⁶ is treated as inexact, and the roots are then marked approximate.
