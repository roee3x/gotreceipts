# The image the checks of this sample run in. An exact version, so that the image of a
# commit is the same image tomorrow.
FROM python:3.14.5-slim

WORKDIR /app

# pip itself first. The check "audit" looks at every package in the image, and pip is one.
RUN python -m pip install --no-cache-dir --upgrade pip

# The tools of the gate, at fixed versions. They are a layer of their own, so that Docker
# builds it again only when the list of tools changes.
COPY requirements-dev.txt ./
RUN python -m pip install --no-cache-dir --requirement requirements-dev.txt

# The project, as it is in the commit.
COPY . .
