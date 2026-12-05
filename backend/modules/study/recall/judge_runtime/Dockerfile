FROM python:3.12-slim-bookworm
RUN apt-get update \
    && apt-get install -y --no-install-recommends g++ \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir numpy==2.3.5 pandas==2.3.3 scikit-learn==1.7.2 matplotlib==3.10.8
COPY run.py /opt/review-judge/run.py
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MPLBACKEND=Agg MPLCONFIGDIR=/tmp/matplotlib
WORKDIR /work
USER 65534:65534
ENTRYPOINT ["python", "-I", "/opt/review-judge/run.py"]
