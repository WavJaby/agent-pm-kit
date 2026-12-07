# L3d-project-term state

State: done (gates below). Task: per-project term in route_model (L3d F5b, req:84; PM chose option 1: p_j + q_jk + r_jck).
- route_model: Model/fit/rank take sigma_p + project; log_obs carries project (LEGACY -> None, pool only). Var split rho^2 | rho(1-rho) | 1-rho.
- route.py rank: --project, project line + thin-data notice, JSON project/project_outcomes/project_thin. Outside a repo -> pool.
- config: route.sigma_p_logit 0.5 (unfitted), route.project_min_n 20. SKILL §3.1 step 3 (old step 3 -> 4, ref at §11 updated).
- tests: test_route Project class; sigma_p 0 check done by hand: B then picks X (test discriminates).
Traps: none; the F5a CHANGELOG clause "The model ignores project" was removed (superseded).
