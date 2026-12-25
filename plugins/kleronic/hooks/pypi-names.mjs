// Well-known Python packages, each one read as public on PyPI on 24 Dec 2026. Two uses: the only names ever suggested in place of
// one PyPI does not have (anyone can publish a near miss, so nothing is suggested from a search), and names that may be looked up when
// which index an install asks can't be told, since they give nothing away.
const NAMES = new Set(`accelerate adafruit-blinka aiobotocore aiofiles aiohttp aiohttp-cors aiokafka aiomysql aioredis aiosignal aiosqlite airtable-python-wrapper alembic
alpaca-py alpha-vantage altair amplitude-analytics amqp annotated-types ansible ansible-core anthropic anyio apache-airflow apscheduler arcade
argon2-cffi argostranslate ariadne arrow asgiref assemblyai astroid asyncpg attrs auth0-python authlib autopep8 aws-cdk-lib aws-lambda-powertools
awscli azure-core azure-cosmos azure-functions azure-identity azure-keyvault-secrets azure-storage-blob babel backoff backtrader bandit bcrypt beanie
beautifulsoup4 behave bentoml billiard bitcoinlib bitsandbytes black bleach bleak blinker bokeh boltons boto3 botocore bottle braintree briefcase
brotli build cachecontrol cachetools cairosvg camelot-py cassandra-driver catboost cattrs ccxt celery certbot certifi cffi chameleon channels chardet
charset-normalizer chromadb clearml clerk-backend-api click clickhouse-connect clickhouse-driver cloudpickle cloudscraper cohere colorama comet-ml
confluent-kafka cookiecutter coverage crawl4ai crewai croniter cryptography cssselect curl-cffi customtkinter cx-freeze cx-oracle cython dagster
daphne dash dask databases dataclasses-json datadog datasets dateparser dbt-core dbt-postgres ddtrace decorator deep-translator deepdiff deepgram-sdk
defusedxml deprecated diffusers dill discord-py diskcache django django-allauth django-celery-beat django-cors-headers django-debug-toolbar
django-environ django-extensions django-filter django-ninja django-redis django-storages django-stubs djangorestframework
djangorestframework-simplejwt docker docopt docxtpl dramatiq drf-spectacular dspy duckdb dvc dynaconf easyocr ecdsa einops elasticsearch elevenlabs
email-validator environs eth-account evaluate eventlet evidently fabric factory-boy faiss-cpu fake-useragent faker falcon fastapi fastapi-cli fastmcp
fastparquet feast feedparser ffmpeg-python filelock fiona fire firebase-admin firecrawl-py flake8 flask flask-cors flask-jwt-extended flask-limiter
flask-login flask-mail flask-migrate flask-restful flask-socketio flask-sqlalchemy flask-wtf flax flet flit-core flower folium fpdf2 freezegun
frozenlist fsspec ftfy fuzzywuzzy gcsfs gensim geopandas geopy gevent gitpython google-api-core google-api-python-client google-auth
google-auth-httplib2 google-auth-oauthlib google-cloud-aiplatform google-cloud-bigquery google-cloud-core google-cloud-firestore google-cloud-logging
google-cloud-pubsub google-cloud-secret-manager google-cloud-storage google-genai google-generativeai googleapis-common-protos googletrans gql gradio
graphene graphql-core great-expectations greenlet groq grpcio grpcio-tools gtts guidance gunicorn h11 h2 h5py hatch hatchling haystack-ai hiredis
holidays html5lib httpcore httpie httpx hubspot-api-client huey huggingface-hub humanize hydra-core hypercorn hypothesis idna imageio imageio-ffmpeg
importlib-metadata importlib-resources inflect inflection influxdb-client inquirer instaloader instructor intercom-python invoke ipykernel ipython
ipywidgets isort itsdangerous jax jaxlib jedi jinja2 jinja2-time jira jmespath joblib jsonpath-ng jsonpickle jsonschema jupyter jupyterlab
kafka-python kedro keras keyring kivy kombu kubernetes lancedb langchain langchain-anthropic langchain-community langchain-core langchain-openai
langchain-text-splitters langdetect langgraph langsmith lark libcst librosa lightgbm lightning litellm litestar llama-cpp-python llama-index
llama-index-core locust logfire loguru luigi lxml lz4 mailchimp-transactional mako mangum markdown markdown-it-py markdownify markupsafe marshmallow
matplotlib maturin mcp mechanize mistralai mistune mixpanel mkdocs mkdocs-material mkdocstrings mlflow mock modal mongoengine more-itertools moto
motor moviepy msal msgpack msrest multidict mutagen mypy mypy-extensions mysql-connector-python mysqlclient nats-py nbconvert nbformat neo4j
nest-asyncio networkx newrelic newspaper3k nh3 nicegui nltk notebook notion-client nox nuitka numba numexpr numpy oauthlib ollama omegaconf onnx
onnxruntime openai openai-whisper opencv-contrib-python opencv-python opencv-python-headless openpyxl opensearch-py opentelemetry-api
opentelemetry-exporter-otlp opentelemetry-sdk optax optuna oracledb orjson osmnx packaging pandas pandas-ta papermill paramiko parsel parso passlib
paypalrestsdk pdf2image pdfminer-six pdfplumber pdm pdoc peewee peft pendulum pexpect pgvector phonenumbers pika pillow pinecone pinecone-client pip
pip-audit pip-tools pipenv platformdirs playwright plotly pluggy ply poetry poetry-core polars postgrest posthog praw pre-commit prefect premailer
prettytable prometheus-client prompt-toolkit protobuf psutil psycopg psycopg2 psycopg2-binary pulumi pyarrow pyasn1 pyaudio pyautogen pyautogui
pybind11 pycodestyle pycparser pycryptodome pycryptodomex pydantic pydantic-ai pydantic-core pydantic-settings pydocstyle pydub pyflakes pygame
pygithub pyglet pygments pyinstaller pyjwt pylint pymilvus pymongo pymupdf pymysql pynacl pynput pynvml pyodbc pyopenssl pyotp pyparsing pypdf pypdf2
pyppeteer pyproj pyqt5 pyqt6 pyramid pyright pyserial pyside6 pytesseract pytest pytest-asyncio pytest-cov pytest-django pytest-env pytest-httpx
pytest-mock pytest-timeout pytest-xdist python-barcode python-dateutil python-docx python-dotenv python-engineio python-gitlab python-jose
python-json-logger python-ldap python-levenshtein python-magic python-multipart python-pptx python-slugify python-socketio python-telegram-bot
pytorch-lightning pyttsx3 pytz pyusb pywin32 pyyaml pyzmq qdrant-client qrcode quantlib quart questionary rapidfuzz rasterio ray readability-lxml
redis reflex regex replicate reportlab requests requests-html requests-oauthlib requests-toolbelt resend responses respx retrying rich robotframework
rope rpi-gpio rq rsa ruamel-yaml ruff s3fs s3transfer safetensors safety sagemaker sanic schedule scikit-build-core scikit-image scikit-learn scipy
scrapy seaborn segment-analytics-python selenium semantic-kernel sendgrid sentence-transformers sentencepiece sentry-sdk setuptools setuptools-scm sh
shapely shopifyapi simplejson six slack-bolt slack-sdk slowapi smbus2 smolagents sniffio snowflake-connector-python snowflake-sqlalchemy solana
sortedcontainers sounddevice soundfile spacy speechrecognition sphinx sphinx-rtd-theme sqlalchemy sqlmodel sqlparse sse-starlette starlette
statsmodels strawberry-graphql streamlit stripe structlog suds-community supabase svgwrite sympy tables tabula-py tabulate tavily-python telethon
tenacity tensorboard tensorflow termcolor terraform-local textblob textual thefuzz tiktoken timm together tokenizers toml tomli tomlkit toolz torch
torchaudio torchmetrics torchvision tornado tortoise-orm tox tqdm trafilatura transformers tree-sitter trio triton trl tweepy twilio twine typer
types-python-dateutil types-pyyaml types-redis types-requests typing-extensions typing-inspect tzdata tzlocal ujson ultralytics
undetected-chromedriver unidecode unstructured urllib3 uv uvicorn uvloop validators vcrpy vectorbt vine virtualenv vllm voila wand wandb watchdog
watchfiles weasyprint weaviate-client web3 webdriver-manager websocket-client websockets werkzeug wheel whitenoise wordcloud workos wrapt xarray
xgboost xlrd xlsxwriter xlwt xmltodict yapf yarl yfinance yt-dlp zeep zipp zstandard`.split(/\s+/));

export const isKnownPy = (name) => NAMES.has(name);
export const knownPy = () => [...NAMES];
/** Of those, the ones their makers have left or renamed (what each one's PyPI page said on 25 Dec 2026): never suggested to anyone. PyPI has no
 *  mark for it that a small request could read. */
const RETIRED = new Set('aioredis bleach fuzzywuzzy google-auth-httplib2 google-generativeai mkdocs-material motor passlib paypalrestsdk pinecone-client pynvml pypdf2 pyppeteer svgwrite terraform-local'.split(' '));
export const suggestedPy = () => [...NAMES].filter((n) => !RETIRED.has(n));
