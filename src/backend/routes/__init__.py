from flask import Blueprint

bp = Blueprint('dashboard', __name__)

# Sub-modules register their routes on `bp` via `from . import bp`.
# bp must be defined before the imports below to avoid circular references.
from . import views, api_data, api_vendor, api_ai, api_admin, api_upload, auth