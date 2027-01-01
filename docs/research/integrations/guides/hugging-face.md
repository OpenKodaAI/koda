# Hugging Face setup

Create a fine-grained access token with only required repository reads. Keep inference billing disabled unless approved.

[Vendor instructions](https://huggingface.co/docs/hub/agents-mcp) · [Evidence and open checks](../hugging-face.md)

Review the connection methods in order. `token` (Authorization).

## Permissions to review

- Read data (read). `model_search`, `dataset_search`, `hub_repo_details`
- Make changes (write). `run_inference`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
