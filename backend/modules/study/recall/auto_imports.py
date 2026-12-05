"""Handwritten-exam mode: run code that leaves out imports, without shifting its line numbers.

Only names the code actually uses (and never defines itself) are imported, so plain algorithm
answers stay as fast as before. Python code is wrapped in ``exec(compile(..., "main.py"))`` and
C++ gets a ``#line 1`` directive, so errors still point at the lines the student wrote.
"""
from __future__ import annotations

import ast
import re

# Module aliases used as `alias.something`.
PY_MODULES = {
    "pd": "import pandas as pd", "np": "import numpy as np", "plt": "import matplotlib.pyplot as plt",
    "matplotlib": "import matplotlib", "math": "import math", "random": "import random", "re": "import re",
    "json": "import json", "itertools": "import itertools", "functools": "import functools",
    "collections": "import collections", "heapq": "import heapq", "bisect": "import bisect",
    "statistics": "import statistics", "time": "import time", "datetime": "import datetime",
    "sys": "import sys", "os": "import os", "copy": "import copy", "string": "import string",
    "operator": "import operator", "decimal": "import decimal", "fractions": "import fractions",
}

_SKLEARN = {
    "linear_model": "LinearRegression LogisticRegression Ridge Lasso ElasticNet SGDClassifier SGDRegressor Perceptron RidgeClassifier",
    "neighbors": "KNeighborsClassifier KNeighborsRegressor NearestNeighbors",
    "tree": "DecisionTreeClassifier DecisionTreeRegressor plot_tree export_text export_graphviz",
    "ensemble": "RandomForestClassifier RandomForestRegressor GradientBoostingClassifier GradientBoostingRegressor "
                "AdaBoostClassifier AdaBoostRegressor BaggingClassifier VotingClassifier StackingClassifier ExtraTreesClassifier IsolationForest",
    "svm": "SVC SVR LinearSVC LinearSVR",
    "naive_bayes": "GaussianNB MultinomialNB BernoulliNB ComplementNB",
    "cluster": "KMeans DBSCAN AgglomerativeClustering MiniBatchKMeans MeanShift SpectralClustering",
    "decomposition": "PCA TruncatedSVD NMF FastICA",
    "preprocessing": "StandardScaler MinMaxScaler MaxAbsScaler RobustScaler Normalizer Binarizer LabelEncoder "
                     "OneHotEncoder OrdinalEncoder PolynomialFeatures label_binarize",
    "model_selection": "train_test_split cross_val_score cross_validate GridSearchCV RandomizedSearchCV KFold "
                       "StratifiedKFold LeaveOneOut learning_curve validation_curve",
    "metrics": "accuracy_score precision_score recall_score f1_score confusion_matrix classification_report "
               "mean_squared_error mean_absolute_error r2_score roc_auc_score roc_curve auc precision_recall_curve "
               "silhouette_score ConfusionMatrixDisplay log_loss",
    "datasets": "load_iris load_wine load_breast_cancer load_digits load_diabetes make_classification make_blobs "
                "make_regression make_moons make_circles",
    "pipeline": "Pipeline make_pipeline",
    "impute": "SimpleImputer KNNImputer",
    "feature_extraction.text": "CountVectorizer TfidfVectorizer TfidfTransformer",
    "feature_selection": "SelectKBest chi2 f_classif mutual_info_classif RFE VarianceThreshold",
    "neural_network": "MLPClassifier MLPRegressor",
    "compose": "ColumnTransformer",
}
_STDLIB = {
    "collections": "Counter defaultdict deque OrderedDict namedtuple",
    "heapq": "heappush heappop heapify nlargest nsmallest",
    "bisect": "bisect_left bisect_right insort",
    "functools": "lru_cache reduce cmp_to_key cache partial",
    "itertools": "permutations combinations combinations_with_replacement product accumulate chain groupby",
    "math": "gcd inf",
    "copy": "deepcopy",
}
# Bare names imported from their module, e.g. `LogisticRegression` -> sklearn.linear_model.
PY_NAMES = {name: f"from sklearn.{module} import {name}" for module, names in _SKLEARN.items() for name in names.split()}
PY_NAMES.update({name: f"from {module} import {name}" for module, names in _STDLIB.items() for name in names.split()})

CPP_UNQUALIFIED = re.compile(r"(?<![\w:])(cout|cin|endl|vector|string|map|set|unordered_map|unordered_set|pair|queue|stack|priority_queue|sort|max|min|swap|getline)\b")


def _python_names(source: str) -> tuple[set[str], set[str]]:
    """Names the code reads, and names it binds itself."""
    tree = ast.parse(source)
    used, bound = set(), set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Name):
            (used if isinstance(node.ctx, ast.Load) else bound).add(node.id)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            bound.add(node.name)
        elif isinstance(node, ast.arg):
            bound.add(node.arg)
        elif isinstance(node, ast.alias):
            bound.add((node.asname or node.name).split(".")[0])
        elif isinstance(node, ast.ExceptHandler) and node.name:
            bound.add(node.name)
    return used, bound


def _python_names_fallback(source: str) -> tuple[set[str], set[str]]:
    # Newer syntax than the backend's Python can parse: a conservative token scan.
    code = re.sub(r"#.*", "", source)
    used = set(re.findall(r"\b[A-Za-z_]\w*\b", code))
    bound = set(re.findall(r"^\s*(?:def|class)\s+(\w+)", code, re.M))
    bound |= set(re.findall(r"^\s*(\w+)\s*=", code, re.M))
    for line in re.findall(r"^\s*(?:from\s+\S+\s+)?import\s+(.+)$", code, re.M):
        bound |= {part.split(" as ")[-1].strip().split(".")[0] for part in line.split(",")}
    return used, bound


def missing_python_imports(source: str) -> list[str]:
    try:
        used, bound = _python_names(source)
    except SyntaxError:
        used, bound = _python_names_fallback(source)
    lines = []
    for name in sorted(used - bound):
        statement = PY_MODULES.get(name) or PY_NAMES.get(name)
        if statement and statement not in lines:
            lines.append(statement)
    return lines


def prepare_python(source: str) -> tuple[str, list[str]]:
    imports = missing_python_imports(source)
    if not imports:
        return source, []
    # compile() under the student's own file name keeps traceback line numbers unchanged.
    wrapper = "\n".join([
        *imports,
        f"_review_src = {source!r}",
        # Register the original text so tracebacks print the student's line, not the wrapper's.
        # The default C-level hook reads main.py from disk (the wrapper), so print through `traceback`.
        "import linecache as _review_lc; _review_lc.cache['main.py'] = (len(_review_src), None, _review_src.splitlines(True), 'main.py')",
        "import sys as _review_sys, traceback as _review_tb; _review_sys.excepthook = lambda t, v, tb: _review_tb.print_exception(t, v, tb)",
        "exec(compile(_review_src, 'main.py', 'exec'))",
    ]) + "\n"
    return wrapper, imports


def prepare_cpp(source: str) -> tuple[str, list[str]]:
    has_include = re.search(r"^\s*#\s*include\b", source, re.M)
    has_using = re.search(r"\busing\s+namespace\s+std\s*;", source)
    added = []
    if not has_include:
        added.append("#include <bits/stdc++.h>")
    if not has_using and (not has_include or CPP_UNQUALIFIED.search(source)):
        added.append("using namespace std;")
    if not added:
        return source, []
    # #line keeps compiler diagnostics on the student's own line numbers.
    return "\n".join(added) + "\n#line 1\n" + source, added


def prepare_source(language: str, source: str, enabled: bool) -> tuple[str, list[str]]:
    if not enabled:
        return source, []
    return prepare_cpp(source) if language == "cpp" else prepare_python(source)


_WRAPPER_FRAME = re.compile(r'  File "/work/main\.py", line \d+, in <module>\n    exec\(compile\(_review_src.*\n(?:\s*[\^~]+\s*\n)?')


def clean_stderr(stderr: str) -> str:
    """Hide the exec wrapper's own traceback frame and show the student's file as /work/main.py."""
    return _WRAPPER_FRAME.sub("", stderr).replace('File "main.py"', 'File "/work/main.py"')
